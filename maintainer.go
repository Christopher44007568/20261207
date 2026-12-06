package offlineindex

import (
	"fmt"
	"sync"
)

// StepKind is one maintenance operation of the offline search index.
type StepKind string

const (
	StepAdd     StepKind = "add"
	StepUpdate  StepKind = "update"
	StepDelete  StepKind = "delete"
	StepRebuild StepKind = "rebuild"
)

// Step is a single queued maintenance operation.
type Step struct {
	Kind StepKind
	ID   string // stable record identity; empty for rebuild
	Body string
}

// DraftState separates local draft progress from server synchronization:
// a completed draft is NOT the same as a synced draft.
type DraftState string

const (
	DraftOpen     DraftState = "open"
	DraftFailed   DraftState = "failed"
	DraftComplete DraftState = "complete"
	DraftSynced   DraftState = "synced"
)

// Maintainer owns the maintenance draft for one target index.
type Maintainer struct {
	Target string
	Index  *Index

	mu         sync.Mutex
	steps      []Step
	failedStep *Step
	failErr    error
	state      DraftState
}

func NewMaintainer(target string, idx *Index) *Maintainer {
	return &Maintainer{Target: target, Index: idx, state: DraftOpen}
}

// Enqueue appends a maintenance step to the draft.
func (m *Maintainer) Enqueue(s Step) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.steps = append(m.steps, s)
	if m.state == DraftComplete || m.state == DraftSynced {
		m.state = DraftOpen
	}
}

// Apply runs every queued step against the index. If any step fails, the
// draft is marked failed with the failing step recorded; the draft can
// then never be confused with a server-synced state.
func (m *Maintainer) Apply() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i, s := range m.steps {
		if err := m.applyStep(s); err != nil {
			m.failedStep = &m.steps[i]
			m.failErr = err
			m.state = DraftFailed
			m.steps = m.steps[i+1:]
			return fmt.Errorf("offlineindex: step %d (%s) failed: %w", i, s.Kind, err)
		}
	}
	m.steps = nil
	m.failedStep = nil
	m.failErr = nil
	m.state = DraftComplete // local only; NOT synced yet
	return nil
}

func (m *Maintainer) applyStep(s Step) error {
	switch s.Kind {
	case StepAdd:
		m.Index.Add(s.ID, s.Body)
	case StepUpdate:
		m.Index.Update(s.ID, s.Body)
	case StepDelete:
		m.Index.Delete(s.ID)
	case StepRebuild:
		return m.Index.Rebuild()
	default:
		return fmt.Errorf("unknown step kind %q", s.Kind)
	}
	return nil
}

// Sync pushes the completed draft to the backend. Only a complete,
// non-failed draft may sync; the sync acknowledgement is what turns a
// completed draft into DraftSynced.
func (m *Maintainer) Sync(push func(target string) error) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state == DraftFailed {
		return fmt.Errorf("offlineindex: draft has failed step %+v: %w", *m.failedStep, m.failErr)
	}
	if m.state != DraftComplete {
		return fmt.Errorf("offlineindex: draft not complete (state=%s)", m.state)
	}
	if err := push(m.Target); err != nil {
		return err // still complete locally, but not synced
	}
	m.state = DraftSynced
	return nil
}

// State reports the draft state and the failed step, if any.
func (m *Maintainer) State() (DraftState, *Step, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.state, m.failedStep, m.failErr
}

// Registry lets the user switch maintenance targets quickly. Switching
// only selects another maintainer; no target's draft or index is touched.
type Registry struct {
	mu       sync.RWMutex
	byTarget map[string]*Maintainer
}

func NewRegistry() *Registry {
	return &Registry{byTarget: make(map[string]*Maintainer)}
}

func (r *Registry) Get(target string) (*Maintainer, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	m, ok := r.byTarget[target]
	return m, ok
}

func (r *Registry) GetOrCreate(target string, idx *Index) *Maintainer {
	r.mu.Lock()
	defer r.mu.Unlock()
	if m, ok := r.byTarget[target]; ok {
		return m
	}
	m := NewMaintainer(target, idx)
	r.byTarget[target] = m
	return m
}

// Filter restricts records to a display scope. It is a pure function over
// an already-fetched result set: filtering only adjusts what is shown and
// never mutates the index, the store, or any maintenance draft, so rapidly
// switching filter targets is always safe.
func Filter(records []Record, scope func(Record) bool) []Record {
	if scope == nil {
		return records
	}
	out := make([]Record, 0, len(records))
	for _, r := range records {
		if scope(r) {
			out = append(out, r)
		}
	}
	return out
}
