package pcvm

import (
	"fmt"
	"sort"
	"sync"
	"time"
)

// Checkpoint is an old UI state of the pagination cache version manager.
// Rolling back to it applies the checkpoint's conditions as a view mask:
// records that do not match are hidden, never deleted from the cache.
type Checkpoint struct {
	ID          string            `json:"id"`
	BizID       BizID             `json:"bizId"`
	Name        string            `json:"name"`
	Note        string            `json:"note,omitempty"`
	Conditions  map[string]string `json:"conditions"`
	DataVersion int64             `json:"dataVersion,omitempty"`
	CreatedAt   time.Time         `json:"createdAt"`
}

// HiddenRecord describes one record masked out by a checkpoint view.
type HiddenRecord struct {
	ID     string `json:"id"`
	Reason string `json:"reason"`
}

// ViewResult is the checkpoint-masked projection of one cached page.
type ViewResult struct {
	CheckpointID      string            `json:"checkpointId"`
	Name              string            `json:"name"`
	Conditions        map[string]string `json:"conditions"`
	PinnedDataVersion int64             `json:"pinnedDataVersion,omitempty"`
	TotalBeforeMask   int               `json:"totalBeforeMask"`
	VisibleCount      int               `json:"visibleCount"`
	HiddenCount       int               `json:"hiddenCount"`
	VisibleRecords    []Record          `json:"visibleRecords"`
	Hidden            []HiddenRecord    `json:"hidden"`
}

// CheckpointStore keeps checkpoints and the active rollback target per biz.
type CheckpointStore struct {
	mu          sync.RWMutex
	checkpoints map[string]*Checkpoint
	active      map[BizID]string
	seq         uint64
	clock       Clock
}

// NewCheckpointStore creates an empty checkpoint store.
func NewCheckpointStore(clock Clock) *CheckpointStore {
	if clock == nil {
		clock = SystemClock{}
	}
	return &CheckpointStore{
		checkpoints: make(map[string]*Checkpoint),
		active:      make(map[BizID]string),
		clock:       clock,
	}
}

// Create stores a new checkpoint with a generated id.
func (s *CheckpointStore) Create(biz BizID, name string, conditions map[string]string, dataVersion int64, note string) *Checkpoint {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq++
	cp := &Checkpoint{
		ID:          fmt.Sprintf("cp-%d-%d", s.clock.Now().UnixNano(), s.seq),
		BizID:       biz,
		Name:        name,
		Note:        note,
		Conditions:  cloneStringMap(conditions),
		DataVersion: dataVersion,
		CreatedAt:   s.clock.Now(),
	}
	s.checkpoints[cp.ID] = cp
	return cloneCheckpoint(cp)
}

// Seed stores a checkpoint with a caller-chosen id (sample fixtures).
func (s *CheckpointStore) Seed(cp *Checkpoint) *Checkpoint {
	s.mu.Lock()
	defer s.mu.Unlock()
	if cp.CreatedAt.IsZero() {
		cp.CreatedAt = s.clock.Now()
	}
	cp.Conditions = cloneStringMap(cp.Conditions)
	s.checkpoints[cp.ID] = cp
	return cloneCheckpoint(cp)
}

// Get returns a checkpoint by id, or ErrCheckpointNotFound.
func (s *CheckpointStore) Get(id string) (*Checkpoint, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	cp, ok := s.checkpoints[id]
	if !ok {
		return nil, ErrCheckpointNotFound
	}
	return cloneCheckpoint(cp), nil
}

// List returns checkpoints for a business, oldest first.
func (s *CheckpointStore) List(biz BizID) []*Checkpoint {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]*Checkpoint, 0, len(s.checkpoints))
	for _, cp := range s.checkpoints {
		if biz != "" && cp.BizID != biz {
			continue
		}
		out = append(out, cloneCheckpoint(cp))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.Before(out[j].CreatedAt) })
	return out
}

// Rollback makes cpID the active checkpoint view for its business.
func (s *CheckpointStore) Rollback(cpID string) (*Checkpoint, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cp, ok := s.checkpoints[cpID]
	if !ok {
		return nil, ErrCheckpointNotFound
	}
	s.active[cp.BizID] = cpID
	return cloneCheckpoint(cp), nil
}

// ClearActive removes the active rollback target for a business.
func (s *CheckpointStore) ClearActive(biz BizID) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.active, biz)
}

// ActiveID returns the active checkpoint id for a business, if any.
func (s *CheckpointStore) ActiveID(biz BizID) string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.active[biz]
}

// Resolve returns the checkpoint to apply: explicitID wins, otherwise the
// active rollback checkpoint for the business.
func (s *CheckpointStore) Resolve(explicitID string, biz BizID) (*Checkpoint, error) {
	if explicitID != "" {
		return s.Get(explicitID)
	}
	activeID := s.ActiveID(biz)
	if activeID == "" {
		return nil, nil
	}
	return s.Get(activeID)
}

// ApplyCheckpoint masks page records against the checkpoint conditions.
// It returns a ViewResult and rewrites page.Records to the visible subset;
// the cached entry itself is never modified.
func ApplyCheckpoint(cp *Checkpoint, page *PageData) *ViewResult {
	view := &ViewResult{
		CheckpointID:      cp.ID,
		Name:              cp.Name,
		Conditions:        cloneStringMap(cp.Conditions),
		PinnedDataVersion: cp.DataVersion,
		TotalBeforeMask:   len(page.Records),
		VisibleRecords:    make([]Record, 0, len(page.Records)),
		Hidden:            make([]HiddenRecord, 0),
	}
	visible := make([]Record, 0, len(page.Records))
	for _, record := range page.Records {
		if matchConditions(record, cp.Conditions) {
			visible = append(visible, record)
			view.VisibleRecords = append(view.VisibleRecords, record)
		} else {
			view.Hidden = append(view.Hidden, HiddenRecord{
				ID:     record.ID,
				Reason: fmt.Sprintf("does not satisfy checkpoint conditions %v", cp.Conditions),
			})
		}
	}
	view.VisibleCount = len(view.VisibleRecords)
	view.HiddenCount = len(view.Hidden)
	page.Records = visible
	return view
}

// matchConditions reports whether a record satisfies every equality
// condition. Values are compared through their canonical string form so
// numeric sample fields compare equal to string query values.
func matchConditions(record Record, conditions map[string]string) bool {
	for key, want := range conditions {
		got, ok := record.Fields[key]
		if !ok {
			return false
		}
		if fmt.Sprint(got) != want {
			return false
		}
	}
	return true
}

func cloneStringMap(in map[string]string) map[string]string {
	if len(in) == 0 {
		return map[string]string{}
	}
	out := make(map[string]string, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

func cloneCheckpoint(in *Checkpoint) *Checkpoint {
	if in == nil {
		return nil
	}
	out := *in
	out.Conditions = cloneStringMap(in.Conditions)
	return &out
}

// ErrCheckpointNotFound is returned for unknown checkpoint ids.
var ErrCheckpointNotFound = &pcvmError{msg: "checkpoint not found"}
