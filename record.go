package offlineindex

import (
	"sort"
	"sync"
)

// Record is a single offline document. ID is the stable record identity:
// add, update and delete all address records by ID, never by position.
type Record struct {
	ID   string
	Body string
	Seq  uint64 // monotonic mutation sequence, assigned by Store
}

// Store is the source of truth for raw records. It is never destroyed by
// index corruption or rebuild; when the index is damaged the raw records
// are preserved here first and the index is rebuilt from them afterwards.
type Store struct {
	mu      sync.RWMutex
	records map[string]Record
	seq     uint64
}

func NewStore() *Store {
	return &Store{records: make(map[string]Record)}
}

// Put inserts or updates a record by its stable ID.
func (s *Store) Put(id, body string) Record {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq++
	r := Record{ID: id, Body: body, Seq: s.seq}
	s.records[id] = r
	return r
}

// Delete removes a record by its stable ID. It reports whether it existed.
func (s *Store) Delete(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.records[id]; !ok {
		return false
	}
	delete(s.records, id)
	return true
}

func (s *Store) Get(id string) (Record, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	r, ok := s.records[id]
	return r, ok
}

// All returns every raw record ordered by stable ID, so reconciliation
// between frontend and backend compares a deterministic sequence.
func (s *Store) All() []Record {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Record, 0, len(s.records))
	for _, r := range s.records {
		out = append(out, r)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (s *Store) Len() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.records)
}
