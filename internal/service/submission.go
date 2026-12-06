package service

import (
	"fmt"
	"sort"

	"github.com/local/multitab-audit/internal/store"
)

func errValidation(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrValidation, fmt.Sprintf(format, args...))
}

func errNotFound(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrNotFound, fmt.Sprintf(format, args...))
}

func errConflict(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrConflict, fmt.Sprintf(format, args...))
}

// Submit records one confirmed classification batch from a window. Re-sending
// the exact same payload replays the stored result without creating a new
// version, so client retries are idempotent.
func (s *Service) Submit(windowID string, in SubmissionInput) (*store.Submission, bool, error) {
	if len(in.Classifications) == 0 {
		return nil, false, errValidation("classifications are required")
	}
	s.store.Lock()
	defer s.store.Unlock()
	window, err := s.mustWindow(windowID)
	if err != nil {
		return nil, false, err
	}
	batch, err := s.mustBatch(window.BatchID)
	if err != nil {
		return nil, false, err
	}

	known := map[string]*store.Record{}
	for _, rec := range batch.Records {
		known[rec.ID] = rec
	}
	seen := map[string]bool{}
	classifications := make([]*store.Classification, 0, len(in.Classifications))
	for _, c := range in.Classifications {
		if c.RecordID == "" || c.Category == "" {
			return nil, false, errValidation("record_id and category are required")
		}
		if _, ok := known[c.RecordID]; !ok {
			return nil, false, errValidation("record %q does not belong to batch %q", c.RecordID, batch.ID)
		}
		if seen[c.RecordID] {
			return nil, false, errValidation("duplicate classification for record %q", c.RecordID)
		}
		seen[c.RecordID] = true
		copy := c
		classifications = append(classifications, &copy)
	}

	state := s.store.Snapshot()
	if replayed, ok := s.findReplay(windowID, classifications); ok {
		window.Online = true
		window.LastHeartbeatAt = s.now()
		_ = s.store.Persist()
		return replayed, true, nil
	}

	version := s.latestVersion(windowID) + 1
	sub := &store.Submission{
		WindowID:        windowID,
		BatchID:         batch.ID,
		Version:         version,
		Seq:             s.store.NextSeq(),
		Classifications: classifications,
		SubmittedAt:     s.now(),
	}
	state.Submissions[windowID] = append(state.Submissions[windowID], sub)
	window.LastConfirmedVer = version
	window.Online = true
	window.LastHeartbeatAt = s.now()

	// A late classification can never silently overwrite a pending merge:
	// record the conflict on the window and leave the draft untouched.
	if draft := s.activeMerge(batch.ID); draft != nil {
		for _, c := range classifications {
			if choice, ok := draft.Choices[c.RecordID]; ok && choice.Category != c.Category {
				window.StaleNotices = append(window.StaleNotices, store.StaleNotice{
					RecordID:     c.RecordID,
					Category:     c.Category,
					Reason:       "classification submitted after an open merge draft",
					NoticedAt:    s.now(),
					MergeDraftID: draft.ID,
				})
			}
		}
	}

	if err := s.store.Persist(); err != nil {
		return nil, false, err
	}
	return sub, false, nil
}

func (s *Service) findReplay(windowID string, want []*store.Classification) (*store.Submission, bool) {
	subs := s.store.Snapshot().Submissions[windowID]
	if len(subs) == 0 {
		return nil, false
	}
	latest := subs[len(subs)-1]
	sig := func(list []*store.Classification) string {
		parts := make([]string, 0, len(list))
		for _, c := range list {
			parts = append(parts, c.RecordID+"="+c.Category+"|"+c.Evidence)
		}
		sort.Strings(parts)
		out := ""
		for _, p := range parts {
			out += p + ";"
		}
		return out
	}
	if sig(latest.Classifications) == sig(want) {
		return latest, true
	}
	return nil, false
}

func (s *Service) Evidence(windowID, recordID string) (*ChoiceView, error) {
	s.store.RLock()
	defer s.store.RUnlock()
	window, err := s.mustWindow(windowID)
	if err != nil {
		return nil, err
	}
	c, ver, ok := s.currentChoice(windowID, recordID)
	if !ok {
		return nil, fmt.Errorf("%w: window %q has no classification for record %q", ErrNotFound, windowID, recordID)
	}
	return &ChoiceView{
		WindowID: windowID,
		Window:   window.Name,
		Category: c.Category,
		Evidence: c.Evidence,
		Version:  ver,
		Online:   window.Online,
	}, nil
}
