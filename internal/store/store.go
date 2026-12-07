// Package store keeps reading-budget tasks, recovery drafts and read-only
// history. Everything is in-memory and guarded by a single mutex so the
// HTTP handlers can be exercised by the Go tests without external services.
package store

import (
	"errors"
	"sort"
	"sync"
	"time"
)

var (
	ErrNotFound      = errors.New("store: task not found")
	ErrHistoryLocked = errors.New("store: task completed; history is read-only")
	ErrDraftMismatch = errors.New("store: draft belongs to a different task")
	ErrEpochRejected = errors.New("store: submission epoch does not match the active observer")
	ErrEpochFuture   = errors.New("store: submission epoch is ahead of the active observer")
)

// Filter captures the selected object / filter condition shown in the UI.
type Filter struct {
	ObjectID  string            `json:"objectId"`
	Condition string            `json:"condition"`
	Labels    []string          `json:"labels,omitempty"`
	Extra     map[string]string `json:"extra,omitempty"`
}

// Snapshot is one stable intersection set submitted by the browser.
type Snapshot struct {
	Epoch      int64       `json:"epoch"`
	Paragraphs []Paragraph `json:"paragraphs"`
	ObservedAt time.Time   `json:"observedAt"`
}

// Paragraph mirrors budget.ParagraphUsage without importing the domain package
// into the persistence layer.
type Paragraph struct {
	ParagraphID string  `json:"paragraphId"`
	Ratio       float64 `json:"ratio"`
}

// Task is one reading-budget operation.
type Task struct {
	ID          string     `json:"id"`
	Filter      Filter     `json:"filter"`
	ActiveEpoch int64      `json:"activeEpoch"`
	Status      string     `json:"status"`
	Snapshots   []Snapshot `json:"snapshots"`
	CreatedAt   time.Time  `json:"createdAt"`
	CompletedAt *time.Time `json:"completedAt,omitempty"`
}

const (
	StatusRunning   = "running"
	StatusCompleted = "completed"
)

// Draft is the temporary working state that must be recovered together with
// the original task.
type Draft struct {
	TaskID    string    `json:"taskId"`
	Epoch     int64     `json:"epoch"`
	Filter    Filter    `json:"filter"`
	Body      string    `json:"body"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// Store is safe for concurrent use.
type Store struct {
	mu     sync.RWMutex
	tasks  map[string]*Task
	drafts map[string]*Draft
	seq    int64
}

// New returns an empty store.
func New() *Store {
	return &Store{tasks: map[string]*Task{}, drafts: map[string]*Draft{}}
}

// CreateTask opens a new operation for a selected object / filter condition.
// Updating the filter never mutates an existing task; existing operations keep
// running and a fresh task (with epoch 1) is returned instead.
func (s *Store) CreateTask(f Filter) Task {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq++
	now := time.Now().UTC()
	t := &Task{
		ID:          "task-" + itoa(s.seq),
		Filter:      f,
		ActiveEpoch: 1,
		Status:      StatusRunning,
		CreatedAt:   now,
	}
	s.tasks[t.ID] = t
	return *t
}

// GetTask returns a copy so callers cannot mutate stored state.
func (s *Store) GetTask(id string) (Task, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	t, ok := s.tasks[id]
	if !ok {
		return Task{}, ErrNotFound
	}
	return cloneTask(t), nil
}

// BumpEpoch invalidates every queued snapshot. It is called when the page is
// hidden/resumed or when a font swap changes paragraph geometry and the
// observer is re-created.
func (s *Store) BumpEpoch(taskID string) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.tasks[taskID]
	if !ok {
		return 0, ErrNotFound
	}
	if t.Status == StatusCompleted {
		return 0, ErrHistoryLocked
	}
	t.ActiveEpoch++
	return t.ActiveEpoch, nil
}

// AddSnapshot accepts only the current stable set: snapshots carrying an old
// visible set (stale epoch) or an unknown epoch are rejected.
func (s *Store) AddSnapshot(taskID string, snap Snapshot) (Task, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.tasks[taskID]
	if !ok {
		return Task{}, ErrNotFound
	}
	if t.Status == StatusCompleted {
		return Task{}, ErrHistoryLocked
	}
	switch {
	case snap.Epoch < t.ActiveEpoch:
		return Task{}, ErrEpochRejected
	case snap.Epoch > t.ActiveEpoch:
		return Task{}, ErrEpochFuture
	}
	snap.ObservedAt = time.Now().UTC()
	t.Snapshots = append(t.Snapshots, cloneSnapshot(snap))
	return cloneTask(t), nil
}

// CompleteTask freezes the task; afterwards its history is read-only.
func (s *Store) CompleteTask(taskID string) (Task, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.tasks[taskID]
	if !ok {
		return Task{}, ErrNotFound
	}
	if t.Status != StatusCompleted {
		now := time.Now().UTC()
		t.Status = StatusCompleted
		t.CompletedAt = &now
	}
	return cloneTask(t), nil
}

// ListHistory returns all tasks, newest first. Completed tasks are returned for
// read-only display; running tasks show that existing operations continue.
func (s *Store) ListHistory() []Task {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Task, 0, len(s.tasks))
	for _, t := range s.tasks {
		out = append(out, cloneTask(t))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out
}

// SaveDraft persists the temporary draft against its original task. Drafts of
// completed tasks cannot be written because that history is read-only.
func (s *Store) SaveDraft(d Draft) (Draft, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.tasks[d.TaskID]
	if !ok {
		return Draft{}, ErrNotFound
	}
	if t.Status == StatusCompleted {
		return Draft{}, ErrHistoryLocked
	}
	d.UpdatedAt = time.Now().UTC()
	s.drafts[d.TaskID] = &d
	return d, nil
}

// RecoverDraft returns the draft together with its owning task. The draft is
// only restored with the original task; a mismatched taskID is rejected.
func (s *Store) RecoverDraft(taskID string) (Task, Draft, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	t, ok := s.tasks[taskID]
	if !ok {
		return Task{}, Draft{}, ErrNotFound
	}
	d, ok := s.drafts[taskID]
	if !ok {
		return cloneTask(t), Draft{}, nil
	}
	if d.TaskID != taskID {
		return Task{}, Draft{}, ErrDraftMismatch
	}
	return cloneTask(t), *d, nil
}

// DeleteDraft removes a recovered or discarded draft.
func (s *Store) DeleteDraft(taskID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.tasks[taskID]; !ok {
		return ErrNotFound
	}
	delete(s.drafts, taskID)
	return nil
}

func cloneTask(t *Task) Task {
	c := *t
	c.Filter.Labels = append([]string(nil), t.Filter.Labels...)
	if len(t.Filter.Extra) > 0 {
		c.Filter.Extra = map[string]string{}
		for k, v := range t.Filter.Extra {
			c.Filter.Extra[k] = v
		}
	}
	if len(t.Snapshots) > 0 {
		c.Snapshots = make([]Snapshot, len(t.Snapshots))
		for i, snap := range t.Snapshots {
			c.Snapshots[i] = cloneSnapshot(snap)
		}
	}
	return c
}

func cloneSnapshot(snap Snapshot) Snapshot {
	snap.Paragraphs = append([]Paragraph(nil), snap.Paragraphs...)
	return snap
}

func itoa(n int64) string {
	if n == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}
