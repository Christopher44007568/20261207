package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
)

var ErrNotFound = errors.New("not found")

// Store keeps all state in memory and atomically snapshots it to a JSON file
// after every mutation, so a restart replays exactly the same state.
type Store struct {
	mu       sync.RWMutex
	state    *State
	path     string
	readOnly bool
}

func New(path string) (*Store, error) {
	s := &Store{path: path, state: newState()}
	if path == "" {
		return s, nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return s, nil
		}
		return nil, err
	}
	if err := json.Unmarshal(data, s.state); err != nil {
		return nil, fmt.Errorf("corrupt state file %s: %w", path, err)
	}
	s.ensureMaps()
	return s, nil
}

func newState() *State {
	return &State{
		Batches:       map[string]*Batch{},
		Windows:       map[string]*Window{},
		Submissions:   map[string][]*Submission{},
		Adjudications: map[string]map[string]*Adjudication{},
		MergeDrafts:   map[string]*MergeDraft{},
		Idempotency:   map[string]IdemRecord{},
	}
}

func (s *Store) ensureMaps() {
	base := newState()
	if s.state.Batches == nil {
		s.state.Batches = base.Batches
	}
	if s.state.Windows == nil {
		s.state.Windows = base.Windows
	}
	if s.state.Submissions == nil {
		s.state.Submissions = base.Submissions
	}
	if s.state.Adjudications == nil {
		s.state.Adjudications = base.Adjudications
	}
	if s.state.MergeDrafts == nil {
		s.state.MergeDrafts = base.MergeDrafts
	}
	if s.state.Idempotency == nil {
		s.state.Idempotency = base.Idempotency
	}
}

func (s *Store) Lock()    { s.mu.Lock() }
func (s *Store) Unlock()  { s.mu.Unlock() }
func (s *Store) RLock()   { s.mu.RLock() }
func (s *Store) RUnlock() { s.mu.RUnlock() }

func (s *Store) Snapshot() *State { return s.state }

// NextSeq returns the next monotonic id suffix under the write lock.
func (s *Store) NextSeq() int {
	s.state.Seq++
	return s.state.Seq
}

// Persist must be called while holding the write lock. A nil path means an
// in-memory only store.
func (s *Store) Persist() error {
	if s.path == "" || s.readOnly {
		return nil
	}
	data, err := json.MarshalIndent(s.state, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(s.path)
	tmp, err := os.CreateTemp(dir, "state-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpName, s.path)
}
