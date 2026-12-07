package queue

import (
	"context"
	"encoding/json"
	"log"
	"sync"
	"time"

	"offlinequeue/internal/backend"
	"offlinequeue/internal/domain"
	"offlinequeue/internal/identity"
	"offlinequeue/internal/store"
)

// Engine owns the recoverable queue state and replay coordination.
type Engine struct {
	store   *store.Store
	backend backend.Backend

	mu     sync.Mutex
	state  *domain.State
	runMu  sync.Mutex
	cancel map[string]context.CancelFunc
	wake   chan struct{}

	now                 func() time.Time
	callTimeout         time.Duration
	maxTransientRetries int
}

type Option func(*Engine)

func WithClock(now func() time.Time) Option {
	return func(e *Engine) { e.now = now }
}

func WithCallTimeout(d time.Duration) Option {
	return func(e *Engine) { e.callTimeout = d }
}

func WithTransientRetries(n int) Option {
	return func(e *Engine) { e.maxTransientRetries = n }
}

func New(st *store.Store, b backend.Backend, opts ...Option) (*Engine, error) {
	e := &Engine{
		store:               st,
		backend:             b,
		cancel:              make(map[string]context.CancelFunc),
		wake:                make(chan struct{}, 1),
		now:                 time.Now,
		callTimeout:         2 * time.Second,
		maxTransientRetries: 1,
	}
	for _, opt := range opts {
		opt(e)
	}

	loaded, found, err := st.LoadState()
	if err != nil {
		return nil, err
	}
	if !found {
		loaded = newState()
	}
	restoreInterrupted(loaded, e.now())
	if loaded.Groups == nil {
		loaded.Groups = make(map[string]*domain.Group)
	}
	if loaded.Checkpoint.Cursors == nil {
		loaded.Checkpoint.Cursors = make(map[string]domain.Cursor)
	}
	e.state = loaded
	if _, err := e.saveLocked(); err != nil {
		return nil, err
	}
	return e, nil
}

func newState() *domain.State {
	now := time.Now().UTC()
	return &domain.State{
		SchemaVersion: 1,
		QueueID:       identity.New("queue"),
		Operations:    []*domain.Operation{},
		Groups:        make(map[string]*domain.Group),
		Checkpoint:    domain.Checkpoint{Cursors: make(map[string]domain.Cursor)},
		CreatedAt:     now,
		UpdatedAt:     now,
	}
}

// restoreInterrupted turns a process-crash running item back into queued work.
// The backend operation ledger makes the subsequent replay identity-safe.
func restoreInterrupted(st *domain.State, now time.Time) {
	for _, op := range st.Operations {
		if op.Status != domain.StatusRunning {
			continue
		}
		op.Status = domain.StatusQueued
		op.StartedAt = nil
		op.PauseRequested = false
		op.LastError = &domain.Failure{
			Code:      "interrupted_restart",
			Message:   "刷新或重启时该操作仍在运行；已恢复为待重放，将按操作身份去重",
			Retryable: true,
			Attempt:   op.Attempts,
			At:        now,
		}
		op.UpdatedAt = now
	}
}

func (e *Engine) Now() time.Time { return e.now().UTC() }

func (e *Engine) StatePath() string { return e.store.StatePath() }
func (e *Engine) AuditPath() string { return e.store.AuditPath() }

// Snapshot returns a deep copy plus the latest durable file receipt.
func (e *Engine) Snapshot() *domain.State {
	e.mu.Lock()
	defer e.mu.Unlock()
	cp := cloneState(e.state)
	cp.Disk = e.store.LastDiskReceipt()
	return cp
}

func cloneState(in *domain.State) *domain.State {
	data, _ := json.Marshal(in)
	var out domain.State
	_ = json.Unmarshal(data, &out)
	if out.Groups == nil {
		out.Groups = make(map[string]*domain.Group)
	}
	if out.Checkpoint.Cursors == nil {
		out.Checkpoint.Cursors = make(map[string]domain.Cursor)
	}
	return &out
}

func (e *Engine) saveLocked() (*domain.DiskReceipt, error) {
	e.state.UpdatedAt = e.now().UTC()
	receipt, err := e.store.SaveState(e.state)
	if err != nil {
		return nil, err
	}
	e.state.Disk = receipt
	return receipt, nil
}

func (e *Engine) AuditEvents(limit int) ([]domain.AuditEvent, error) {
	return e.store.ReadAudit(limit)
}

// RecordAudit persists an audit event supplied by a UI stage or external entry.
func (e *Engine) RecordAudit(ev domain.AuditEvent) (domain.AuditEvent, error) {
	if ev.ID == "" {
		ev.ID = identity.New("aud")
	}
	if ev.At.IsZero() {
		ev.At = e.Now()
	}
	if err := e.store.AppendAudit(ev); err != nil {
		return domain.AuditEvent{}, err
	}
	return ev, nil
}

func (e *Engine) audit(kind, message string, mutate func(*domain.AuditEvent)) {
	ev := domain.AuditEvent{
		ID:      identity.New("aud"),
		At:      e.Now(),
		Kind:    kind,
		Message: message,
	}
	if mutate != nil {
		mutate(&ev)
	}
	if err := e.store.AppendAudit(ev); err != nil {
		log.Printf("offlinequeue: append audit failed: %v", err)
	}
}

// Notify wakes a background worker if one is running.
func (e *Engine) Notify() {
	select {
	case e.wake <- struct{}{}:
	default:
	}
}

func (e *Engine) nextSequenceLocked() int64 {
	var max int64
	for _, op := range e.state.Operations {
		if op.Sequence > max {
			max = op.Sequence
		}
	}
	return max + 1
}

func findOperation(st *domain.State, id string) *domain.Operation {
	for _, op := range st.Operations {
		if op.ID == id {
			return op
		}
	}
	return nil
}

func cloneOperation(op *domain.Operation) *domain.Operation {
	data, _ := json.Marshal(op)
	var out domain.Operation
	_ = json.Unmarshal(data, &out)
	return &out
}
