package server

import (
	"context"
	"sync"
	"time"
)

// TaskStatus enumerates the lifecycle states of a sample lookup task.
type TaskStatus string

const (
	StatusRunning   TaskStatus = "running"
	StatusSucceeded TaskStatus = "succeeded"
	StatusFailed    TaskStatus = "failed"
	StatusCanceled  TaskStatus = "canceled"
)

// Task is a sample lookup identified by a business number. Every task owns a
// context so cancellation is independent between tasks.
type Task struct {
	ID          string     `json:"id"`
	BusinessNo  string     `json:"businessNo"`
	Status      TaskStatus `json:"status"`
	Result      any        `json:"result,omitempty"`
	Error       string     `json:"error,omitempty"`
	CreatedAt   time.Time  `json:"createdAt"`
	UpdatedAt   time.Time  `json:"updatedAt"`
	FailedStage string     `json:"failedStage,omitempty"`

	ctx    context.Context
	cancel context.CancelFunc
	doneCh chan struct{}
	closed bool
}

// Registry stores every submitted task and guards it with a mutex.
type Registry struct {
	mu    sync.RWMutex
	tasks map[string]*Task
}

func NewRegistry() *Registry {
	return &Registry{tasks: make(map[string]*Task)}
}

func (r *Registry) add(t *Task) {
	r.mu.Lock()
	r.tasks[t.ID] = t
	r.mu.Unlock()
}

func (r *Registry) Get(id string) (*Task, bool) {
	r.mu.RLock()
	t, ok := r.tasks[id]
	r.mu.RUnlock()
	return t, ok
}

// SafeCopy returns a value copy of the task taken under the lock. Handlers use
// it to avoid racing with the runner goroutine that mutates the live task.
func (r *Registry) SafeCopy(id string) (Task, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	t, ok := r.tasks[id]
	if !ok {
		return Task{}, false
	}
	return *t, true
}

// Cancel marks a running task canceled. Already finished tasks are left alone.
func (r *Registry) Cancel(id string) (*Task, bool) {
	r.mu.Lock()
	t, ok := r.tasks[id]
	if ok && t.Status == StatusRunning {
		t.Status = StatusCanceled
		t.UpdatedAt = time.Now()
		t.cancel()
		t.closed = true
		close(t.doneCh)
	}
	r.mu.Unlock()
	return t, ok
}

// Snapshot returns a JSON-safe copy of all tasks, newest first.
func (r *Registry) Snapshot() []Task {
	r.mu.RLock()
	out := make([]Task, 0, len(r.tasks))
	for _, t := range r.tasks {
		out = append(out, *t)
	}
	r.mu.RUnlock()
	return out
}
