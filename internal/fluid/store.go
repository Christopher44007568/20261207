package fluid

import (
	"errors"
	"sync"
)

// ErrRevisionConflict is returned when a save targets a stale revision.
var ErrRevisionConflict = errors.New("fluid: configuration revision conflict")

// ConflictError carries the current revision so callers can refetch.
type ConflictError struct {
	ExperimentID     string `json:"experimentId"`
	CurrentRevision  int64  `json:"currentRevision"`
	SuppliedRevision int64  `json:"suppliedRevision"`
}

func (e *ConflictError) Error() string { return ErrRevisionConflict.Error() }
func (e *ConflictError) Unwrap() error { return ErrRevisionConflict }

// Stored pairs a config with its opaque monotonic revision.
type Stored struct {
	Config   Config `json:"config"`
	Revision int64  `json:"revision"`
}

// Store keeps experiment configs isolated: each experiment gets its own
// lock so concurrent requests for different experiments never contend.
type Store struct {
	guard  sync.Mutex
	locks  map[string]*sync.RWMutex
	config map[string]Stored
}

// NewStore creates an empty in-memory store.
func NewStore() *Store {
	return &Store{
		locks:  make(map[string]*sync.RWMutex),
		config: make(map[string]Stored),
	}
}

func (s *Store) lockFor(id string) *sync.RWMutex {
	s.guard.Lock()
	defer s.guard.Unlock()
	lock, ok := s.locks[id]
	if !ok {
		lock = &sync.RWMutex{}
		s.locks[id] = lock
	}
	return lock
}

// Get returns the stored config, or the experiment default when no save
// has happened yet. The default is never persisted by a read.
func (s *Store) Get(id string) Stored {
	lock := s.lockFor(id)
	lock.RLock()
	defer lock.RUnlock()
	if stored, ok := s.config[id]; ok {
		return stored
	}
	return Stored{Config: DefaultConfig(id), Revision: 0}
}

// Save validates then writes a config. Illegal scales or 200% zoom
// overflow block the write before any state changes. A non-zero
// baseRevision must match the current revision (optimistic concurrency).
func (s *Store) Save(cfg Config) (Stored, error) {
	if err := Validate(cfg); err != nil {
		return Stored{}, err
	}
	lock := s.lockFor(cfg.ExperimentID)
	lock.Lock()
	defer lock.Unlock()

	current, ok := s.config[cfg.ExperimentID]
	if ok && cfg.BaseRevision != 0 && cfg.BaseRevision != current.Revision {
		return Stored{}, &ConflictError{
			ExperimentID:     cfg.ExperimentID,
			CurrentRevision:  current.Revision,
			SuppliedRevision: cfg.BaseRevision,
		}
	}
	next := current.Revision + 1
	cfg.BaseRevision = 0 // revision is server-owned; never persist the hint
	stored := Stored{Config: cfg, Revision: next}
	s.config[cfg.ExperimentID] = stored
	return stored, nil
}

// Reset clears only the named experiment's override, restoring defaults.
// Other experiments are untouched.
func (s *Store) Reset(id string) Stored {
	lock := s.lockFor(id)
	lock.Lock()
	defer lock.Unlock()
	delete(s.config, id)
	return Stored{Config: DefaultConfig(id), Revision: 0}
}

// ExperimentIDs snapshots the experiments that have a stored override.
func (s *Store) ExperimentIDs() []string {
	s.guard.Lock()
	defer s.guard.Unlock()
	ids := make([]string, 0, len(s.config))
	for id := range s.config {
		ids = append(ids, id)
	}
	return ids
}
