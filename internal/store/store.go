package store

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
)

var ErrNotFound = errors.New("not found")

// Store keeps all durable state in memory and atomically snapshots it to a
// JSON file after every mutation. An empty path means memory-only mode.
type Store struct {
	mu    sync.RWMutex
	state *State
	path  string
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
		return nil, err
	}
	s.ensureMaps()
	return s, nil
}

func newState() *State {
	return &State{
		Schemas: map[string]*Schema{},
		Records: map[string]*Record{},
	}
}

func (s *Store) ensureMaps() {
	if s.state.Schemas == nil {
		s.state.Schemas = map[string]*Schema{}
	}
	if s.state.Records == nil {
		s.state.Records = map[string]*Record{}
	}
}

func (s *Store) Lock()    { s.mu.Lock() }
func (s *Store) Unlock()  { s.mu.Unlock() }
func (s *Store) RLock()   { s.mu.RLock() }
func (s *Store) RUnlock() { s.mu.RUnlock() }

func (s *Store) Snapshot() *State { return s.state }

// NextSeq returns the next monotonic id suffix while holding the write lock.
func (s *Store) NextSeq() int {
	s.state.Seq++
	return s.state.Seq
}

// Persist must be called while holding the write lock.
func (s *Store) Persist() error {
	if s.path == "" {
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
