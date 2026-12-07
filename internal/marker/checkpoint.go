package marker

import (
	"fmt"
	"sort"
	"strings"
)

func (s *Store) CreateCheckpoint(label string) (*Checkpoint, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	label = strings.TrimSpace(label)
	if label == "" {
		label = fmt.Sprintf("检查点 %s", s.nowLocked().Format("01-02 15:04:05"))
	}
	checkpoint := &Checkpoint{
		ID:        s.nextIDLocked("cp"),
		Label:     label,
		CreatedAt: s.nowLocked(),
		Revision:  s.revision,
		Marks:     make([]Mark, 0, len(s.marks)),
		Pending:   make([]*PendingItem, 0, len(s.pending)),
	}
	for _, mark := range s.orderedMarksLocked() {
		checkpoint.Marks = append(checkpoint.Marks, *mark)
	}
	for _, item := range s.pending {
		checkpoint.Pending = append(checkpoint.Pending, clonePending(item))
	}
	s.checkpoints[checkpoint.ID] = checkpoint
	return cloneCheckpoint(checkpoint), nil
}

func (s *Store) ListCheckpoints() []*Checkpoint {
	s.mu.RLock()
	defer s.mu.RUnlock()
	result := make([]*Checkpoint, 0, len(s.checkpoints))
	for _, checkpoint := range s.checkpoints {
		result = append(result, cloneCheckpoint(checkpoint))
	}
	sort.SliceStable(result, func(i, j int) bool { return result[i].CreatedAt.Before(result[j].CreatedAt) })
	return result
}

func (s *Store) RollbackCheckpoint(id string) (*RollbackRecord, *Checkpoint, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	checkpoint, ok := s.checkpoints[id]
	if !ok {
		return nil, nil, ErrCheckpointNotFound
	}
	s.marks = make(map[string]*Mark, len(checkpoint.Marks))
	for i := range checkpoint.Marks {
		mark := checkpoint.Marks[i]
		clone := cloneMark(&mark)
		s.marks[clone.ParagraphID] = &clone
	}
	s.pending = make(map[string]*PendingItem, len(checkpoint.Pending))
	for _, item := range checkpoint.Pending {
		clone := clonePending(item)
		s.pending[clone.ID] = clone
	}
	s.revision = checkpoint.Revision + 1
	record := &RollbackRecord{
		ID:               s.nextIDLocked("rb"),
		CheckpointID:     checkpoint.ID,
		Label:            checkpoint.Label,
		At:               s.nowLocked(),
		RestoredRevision: checkpoint.Revision,
	}
	s.rollbacks = append(s.rollbacks, record)
	return record, cloneCheckpoint(checkpoint), nil
}

func (s *Store) Rollbacks() []*RollbackRecord {
	s.mu.RLock()
	defer s.mu.RUnlock()
	result := append([]*RollbackRecord(nil), s.rollbacks...)
	sort.SliceStable(result, func(i, j int) bool { return result[i].At.Before(result[j].At) })
	return result
}

func cloneCheckpoint(checkpoint *Checkpoint) *Checkpoint {
	if checkpoint == nil {
		return nil
	}
	clone := *checkpoint
	clone.Marks = append([]Mark(nil), checkpoint.Marks...)
	clone.Pending = make([]*PendingItem, 0, len(checkpoint.Pending))
	for _, item := range checkpoint.Pending {
		clone.Pending = append(clone.Pending, clonePending(item))
	}
	return &clone
}
