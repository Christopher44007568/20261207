package service

import (
	"fmt"
	"sort"

	"github.com/local/multitab-audit/internal/store"
)

// CreateMerge builds a non-destructive merge draft from windows' current
// confirmed classifications. Nothing is auto-merged: disagreements stay open
// and later submissions surface as stale conflicts rather than overwriting
// the draft.
func (s *Service) CreateMerge(batchID string, in CreateMergeInput) (*store.MergeDraft, error) {
	s.store.Lock()
	defer s.store.Unlock()
	batch, err := s.mustBatch(batchID)
	if err != nil {
		return nil, err
	}
	if existing := s.activeMerge(batchID); existing != nil {
		return nil, errConflict("an open merge draft %q already exists; cancel or commit it first", existing.ID)
	}

	windowIDs := in.WindowIDs
	if len(windowIDs) == 0 {
		for _, window := range s.store.Snapshot().Windows {
			if window.BatchID == batchID {
				windowIDs = append(windowIDs, window.ID)
			}
		}
		sort.Strings(windowIDs)
	}
	if len(windowIDs) == 0 {
		return nil, errValidation("no windows registered for batch %q", batchID)
	}
	windows := make([]*store.Window, 0, len(windowIDs))
	for _, id := range windowIDs {
		window, ok := s.store.Snapshot().Windows[id]
		if !ok || window.BatchID != batchID {
			return nil, errValidation("window %q does not belong to batch %q", id, batchID)
		}
		windows = append(windows, window)
	}

	draft := &store.MergeDraft{
		ID:        s.newID("merge"),
		BatchID:   batchID,
		WindowIDs: append([]string(nil), windowIDs...),
		Choices:   map[string]store.MergeChoice{},
		CreatedAt: s.now(),
	}
	for _, subs := range s.store.Snapshot().Submissions {
		for _, sub := range subs {
			if sub.BatchID == batchID && sub.Seq > draft.MaxSubSeq {
				draft.MaxSubSeq = sub.Seq
			}
		}
	}
	for _, rec := range batch.Records {
		byCat := map[string][]string{}
		choiceByWindow := map[string]string{}
		for _, window := range windows {
			c, _, ok := s.currentChoice(window.ID, rec.ID)
			if !ok {
				continue
			}
			byCat[c.Category] = append(byCat[c.Category], window.ID)
			choiceByWindow[window.ID] = c.Category
		}
		if len(byCat) == 0 {
			continue // unprocessed records stay untouched
		}
		cats := make([]string, 0, len(byCat))
		for cat := range byCat {
			cats = append(cats, cat)
		}
		sort.Strings(cats)
		primary := cats[0]
		draft.Choices[rec.ID] = store.MergeChoice{
			Category: primary,
			Sources:  byCat[primary],
			Agreed:   len(byCat) == 1,
		}
		if len(byCat) > 1 {
			draft.Conflicts = append(draft.Conflicts, store.MergeConflict{
				RecordID: rec.ID,
				Choices:  choiceByWindow,
			})
		}
	}
	sort.Slice(draft.Conflicts, func(i, j int) bool {
		return draft.Conflicts[i].RecordID < draft.Conflicts[j].RecordID
	})
	s.store.Snapshot().MergeDrafts[draft.ID] = draft
	if err := s.store.Persist(); err != nil {
		return nil, err
	}
	return draft, nil
}

func (s *Service) GetMerge(mergeID string) (*store.MergeDraft, error) {
	s.store.RLock()
	defer s.store.RUnlock()
	draft, ok := s.store.Snapshot().MergeDrafts[mergeID]
	if !ok {
		return nil, errNotFound("merge draft %q", mergeID)
	}
	return draft, nil
}

// CommitMerge applies the draft only after the user explicitly confirms it.
// Records classified by a third window after the draft was created make the
// draft stale: commit is refused so the later classification cannot be
// silently swallowed.
func (s *Service) CommitMerge(mergeID string) (*store.MergeDraft, error) {
	s.store.Lock()
	defer s.store.Unlock()
	draft, ok := s.store.Snapshot().MergeDrafts[mergeID]
	if !ok {
		return nil, errNotFound("merge draft %q", mergeID)
	}
	if draft.Cancelled {
		return nil, errConflict("merge draft %q was cancelled", mergeID)
	}
	if draft.Committed {
		return draft, nil // retry after a crash replays the same result
	}
	batch, err := s.mustBatch(draft.BatchID)
	if err != nil {
		return nil, err
	}
	covered := map[string]bool{}
	for recordID := range draft.Choices {
		covered[recordID] = true
	}
	for _, rec := range batch.Records {
		for _, window := range s.store.Snapshot().Windows {
			if window.BatchID != batch.ID {
				continue
			}
			// Only submissions that arrived after the draft was created can
			// make it stale. Disagreements already captured by the draft stay
			// open as conflicts for explicit adjudication.
			for _, sub := range s.store.Snapshot().Submissions[window.ID] {
				if sub.Seq <= draft.MaxSubSeq {
					continue
				}
				for _, c := range sub.Classifications {
					if c.RecordID != rec.ID {
						continue
					}
					choice, covered := draft.Choices[rec.ID]
					if !covered {
						return nil, fmt.Errorf("%w: record %q was classified after draft %q creation (window %q -> %q)",
							ErrMergeStale, rec.ID, mergeID, window.ID, c.Category)
					}
					if c.Category != choice.Category {
						return nil, fmt.Errorf("%w: window %q reclassified record %q as %q after draft %q creation; draft keeps %q",
							ErrMergeStale, window.ID, rec.ID, c.Category, mergeID, choice.Category)
					}
				}
			}
		}
	}
	now := s.now()
	draft.Committed = true
	draft.CommittedAt = &now
	// The commit records the merged category as an explicit user adjudication
	// per record instead of deleting any window's evidence.
	for recordID, choice := range draft.Choices {
		if s.store.Snapshot().Adjudications[batch.ID] == nil {
			s.store.Snapshot().Adjudications[batch.ID] = map[string]*store.Adjudication{}
		}
		s.store.Snapshot().Adjudications[batch.ID][recordID] = &store.Adjudication{
			RecordID:  recordID,
			Action:    "accept",
			Category:  choice.Category,
			Reason:    "merged via " + mergeID,
			UpdatedAt: now,
		}
	}
	if err := s.store.Persist(); err != nil {
		return nil, err
	}
	return draft, nil
}

// CancelMerge abandons a draft without touching window submissions, raw
// evidence or unprocessed items. The disagreement audit view therefore
// returns exactly to its pre-merge state.
func (s *Service) CancelMerge(mergeID string) (*store.MergeDraft, error) {
	s.store.Lock()
	defer s.store.Unlock()
	draft, ok := s.store.Snapshot().MergeDrafts[mergeID]
	if !ok {
		return nil, errNotFound("merge draft %q", mergeID)
	}
	if draft.Committed {
		return nil, errConflict("merge draft %q is already committed", mergeID)
	}
	if draft.Cancelled {
		return draft, nil
	}
	now := s.now()
	draft.Cancelled = true
	draft.CancelledAt = &now
	if err := s.store.Persist(); err != nil {
		return nil, err
	}
	return draft, nil
}

func (s *Service) ListMerges(batchID string) ([]*store.MergeDraft, error) {
	s.store.RLock()
	defer s.store.RUnlock()
	if _, err := s.mustBatch(batchID); err != nil {
		return nil, err
	}
	var out []*store.MergeDraft
	for _, draft := range s.store.Snapshot().MergeDrafts {
		if draft.BatchID == batchID {
			out = append(out, draft)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.Before(out[j].CreatedAt) })
	return out, nil
}
