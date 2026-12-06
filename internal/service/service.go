package service

import (
	"fmt"
	"time"

	"github.com/local/multitab-audit/internal/store"
)

type Clock func() time.Time

type Service struct {
	store *store.Store
	now   Clock
}

func New(st *store.Store) *Service {
	return &Service{store: st, now: time.Now}
}

func (s *Service) WithClock(c Clock) *Service {
	s.now = c
	return s
}

func (s *Service) newID(prefix string) string {
	return fmt.Sprintf("%s_%d", prefix, s.store.NextSeq())
}

func (s *Service) mustBatch(batchID string) (*store.Batch, error) {
	batch, ok := s.store.Snapshot().Batches[batchID]
	if !ok {
		return nil, fmt.Errorf("%w: batch %q", ErrNotFound, batchID)
	}
	return batch, nil
}

func (s *Service) mustWindow(windowID string) (*store.Window, error) {
	window, ok := s.store.Snapshot().Windows[windowID]
	if !ok {
		return nil, fmt.Errorf("%w: window %q", ErrNotFound, windowID)
	}
	return window, nil
}

func (s *Service) recordByID(batch *store.Batch, recordID string) (*store.Record, error) {
	for _, rec := range batch.Records {
		if rec.ID == recordID {
			return rec, nil
		}
	}
	return nil, fmt.Errorf("%w: record %q", ErrNotFound, recordID)
}

// currentChoice returns the latest confirmed classification a window has for
// a record, together with the submission version it came from.
func (s *Service) currentChoice(windowID, recordID string) (store.Classification, int, bool) {
	var zero store.Classification
	subs := s.store.Snapshot().Submissions[windowID]
	for i := len(subs) - 1; i >= 0; i-- {
		for _, c := range subs[i].Classifications {
			if c.RecordID == recordID {
				return *c, subs[i].Version, true
			}
		}
	}
	return zero, 0, false
}

func (s *Service) latestVersion(windowID string) int {
	subs := s.store.Snapshot().Submissions[windowID]
	if len(subs) == 0 {
		return 0
	}
	return subs[len(subs)-1].Version
}

func (s *Service) adjudication(batchID, recordID string) *store.Adjudication {
	if byRecord, ok := s.store.Snapshot().Adjudications[batchID]; ok {
		return byRecord[recordID]
	}
	return nil
}

func (s *Service) activeMerge(batchID string) *store.MergeDraft {
	for _, draft := range s.store.Snapshot().MergeDrafts {
		if draft.BatchID == batchID && !draft.Committed && !draft.Cancelled {
			return draft
		}
	}
	return nil
}

// mergeStatusFor reports how a record is affected by any merge draft.
func (s *Service) mergeStatusFor(batchID, recordID string) string {
	for _, draft := range s.store.Snapshot().MergeDrafts {
		if draft.BatchID != batchID || draft.Cancelled {
			continue
		}
		if _, ok := draft.Choices[recordID]; !ok {
			continue
		}
		if draft.Committed {
			return "committed"
		}
		return "draft"
	}
	// An active draft exists but does not cover this record: a later
	// classification made the draft stale for it.
	if s.activeMerge(batchID) != nil {
		return "stale"
	}
	return "none"
}
