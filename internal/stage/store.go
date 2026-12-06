package stage

import (
	"fmt"
	"sync"
	"time"
)

// BatchItem is one modification inside a batch request.
type BatchItem struct {
	RecordID string         `json:"recordId"`
	Entry    Entry          `json:"entry"`
	Payload  map[string]any `json:"payload,omitempty"`
}

// BatchResult reports the outcome of one batch item. Ended records always
// report Applied=false with reason STAGE_ENDED and keep their prior state.
type BatchResult struct {
	RecordID   string  `json:"recordId"`
	Applied    bool    `json:"applied"`
	Reason     string  `json:"reason,omitempty"`
	ConflictID string  `json:"conflictId,omitempty"`
	Record     *Record `json:"record,omitempty"`
}

// Store holds stage records with per-stage isolation.
type Store struct {
	guard       sync.Mutex
	locks       map[string]*sync.RWMutex
	records     map[string]*Record
	conflicts   []ConflictEvidence
	conflictSeq int
	recordSeq   int
}

// NewStore creates an empty stage store.
func NewStore() *Store {
	return &Store{
		locks:   make(map[string]*sync.RWMutex),
		records: make(map[string]*Record),
	}
}

func (s *Store) lockFor(stageID string) *sync.RWMutex {
	s.guard.Lock()
	defer s.guard.Unlock()
	lock, ok := s.locks[stageID]
	if !ok {
		lock = &sync.RWMutex{}
		s.locks[stageID] = lock
	}
	return lock
}

// CreateRecord adds a new open record with an active source.
func (s *Store) CreateRecord(stageID, sourceID string, entry Entry) *Record {
	s.guard.Lock()
	s.recordSeq++
	id := fmt.Sprintf("rec-%d", s.recordSeq)
	s.guard.Unlock()

	rec := &Record{
		ID:        id,
		StageID:   stageID,
		Status:    StatusOpen,
		Source:    Source{ID: sourceID, Removed: false},
		LastEntry: entry,
		UpdatedAt: time.Now().UTC(),
	}
	lock := s.lockFor(stageID)
	lock.Lock()
	s.records[id] = rec
	lock.Unlock()
	return cloneRecord(rec)
}

// RemoveSource marks the origin object of a record as removed.
func (s *Store) RemoveSource(recordID string) (*Record, error) {
	rec, lock, err := s.fetch(recordID)
	if err != nil {
		return nil, err
	}
	lock.Lock()
	defer lock.Unlock()
	rec.Source.Removed = true
	rec.UpdatedAt = time.Now().UTC()
	return cloneRecord(rec), nil
}

// Modify updates a record. Ended records reject the write. When the source
// has been removed, the modification is still applied but conflict
// evidence is recorded, distinguishing same-entry from cross-entry edits.
func (s *Store) Modify(recordID string, entry Entry, payload map[string]any) (*Record, *ConflictEvidence, error) {
	rec, lock, err := s.fetch(recordID)
	if err != nil {
		return nil, nil, err
	}
	lock.Lock()
	defer lock.Unlock()

	if rec.Status.IsTerminal() {
		return nil, nil, fmt.Errorf("%w: %s", ErrStageEnded, recordID)
	}

	prior := cloneRecord(rec)
	var evidence *ConflictEvidence
	if rec.Source.Removed {
		reason := ReasonSourceRemovedSameEntry
		if entry != rec.LastEntry {
			reason = ReasonSourceRemovedCrossEntry
		}
		s.guard.Lock()
		s.conflictSeq++
		evidenceID := fmt.Sprintf("conf-%d", s.conflictSeq)
		s.guard.Unlock()
		ev := ConflictEvidence{
			ID:            evidenceID,
			RecordID:      rec.ID,
			StageID:       rec.StageID,
			Reason:        reason,
			Entry:         entry,
			PreviousEntry: rec.LastEntry,
			SourceRemoved: true,
			PriorSnapshot: prior,
			Payload:       clonePayload(payload),
			RecordedAt:    time.Now().UTC(),
		}
		s.guard.Lock()
		s.conflicts = append(s.conflicts, ev)
		s.guard.Unlock()
		rec.Conflicted = true
		evidence = &ev
	}

	rec.Payload = mergePayload(rec.Payload, payload)
	rec.LastEntry = entry
	rec.UpdatedAt = time.Now().UTC()
	return cloneRecord(rec), evidence, nil
}

// BatchModify applies many items. Each item is isolated: one ended record
// never blocks the others, and ended records are never rewritten.
func (s *Store) BatchModify(items []BatchItem) []BatchResult {
	results := make([]BatchResult, 0, len(items))
	for _, item := range items {
		rec, evidence, err := s.Modify(item.RecordID, item.Entry, item.Payload)
		result := BatchResult{RecordID: item.RecordID}
		switch {
		case err != nil && IsStageEnded(err):
			result.Applied = false
			result.Reason = "STAGE_ENDED"
			if current, ok := s.records[item.RecordID]; ok {
				result.Record = cloneRecord(current)
			}
		case err != nil:
			result.Applied = false
			result.Reason = "NOT_FOUND"
		default:
			result.Applied = true
			result.Record = rec
			if evidence != nil {
				result.ConflictID = evidence.ID
				result.Reason = evidence.Reason
			}
		}
		results = append(results, result)
	}
	return results
}

// End transitions a record to the terminal ended status.
func (s *Store) End(recordID string) (*Record, error) {
	rec, lock, err := s.fetch(recordID)
	if err != nil {
		return nil, err
	}
	lock.Lock()
	defer lock.Unlock()
	rec.Status = StatusEnded
	rec.UpdatedAt = time.Now().UTC()
	return cloneRecord(rec), nil
}

func (s *Store) fetch(recordID string) (*Record, *sync.RWMutex, error) {
	s.guard.Lock()
	rec, ok := s.records[recordID]
	s.guard.Unlock()
	if !ok {
		return nil, nil, fmt.Errorf("%w: %s", ErrRecordNotFound, recordID)
	}
	return rec, s.lockFor(rec.StageID), nil
}

// List returns snapshots of every record.
func (s *Store) List() []*Record {
	s.guard.Lock()
	ids := make([]string, 0, len(s.records))
	for id := range s.records {
		ids = append(ids, id)
	}
	s.guard.Unlock()
	out := make([]*Record, 0, len(ids))
	for _, id := range ids {
		s.guard.Lock()
		rec := s.records[id]
		s.guard.Unlock()
		recStageLock := s.lockFor(rec.StageID)
		recStageLock.RLock()
		out = append(out, cloneRecord(rec))
		recStageLock.RUnlock()
	}
	return out
}

// Conflicts returns every recorded piece of conflict evidence.
func (s *Store) Conflicts() []ConflictEvidence {
	s.guard.Lock()
	defer s.guard.Unlock()
	out := make([]ConflictEvidence, len(s.conflicts))
	copy(out, s.conflicts)
	return out
}
