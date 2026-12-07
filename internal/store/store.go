package store

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"sync"
	"time"

	"hcdiff/internal/diff"
)

// ErrNotFound is returned when an import or hunk id does not exist.
var ErrNotFound = errors.New("record not found")

// ImportRequest is one high-contrast session payload. ImportID is the
// idempotency key: replaying the same high-contrast step with the same
// ImportID reuses the original business result instead of recomputing it.
type ImportRequest struct {
	ImportID  string `json:"importId"`
	Session   string `json:"session"`
	File      string `json:"file"`
	LeftRev   string `json:"leftRev"`
	RightRev  string `json:"rightRev"`
	LeftText  string `json:"leftText"`
	RightText string `json:"rightText"`
}

// Record is the persisted business result of one high-contrast import.
type Record struct {
	Source    diff.Source `json:"source"`
	Rows      []diff.Row  `json:"rows"`
	Hunks     []diff.Hunk `json:"hunks"`
	Checksum  string      `json:"checksum"`
	CreatedAt time.Time   `json:"createdAt"`
	// Reused is true when this record was returned by a repeated import
	// rather than freshly computed.
	Reused bool `json:"reused"`
}

// Store is an in-memory, concurrency-safe record store.
type Store struct {
	mu      sync.RWMutex
	records map[string]*Record
	order   []string
}

// New creates an empty store.
func New() *Store {
	return &Store{records: make(map[string]*Record)}
}

// Import creates a record on first sight of an ImportID, or returns the
// existing business result on repeated imports (idempotent replay).
func (s *Store) Import(req ImportRequest) (*Record, bool, error) {
	if req.ImportID == "" {
		return nil, false, errors.New("importId is required")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if existing, ok := s.records[req.ImportID]; ok {
		existing.Reused = true
		return existing, true, nil
	}

	source := diff.Source{
		ImportID: req.ImportID,
		Session:  req.Session,
		File:     req.File,
		LeftRev:  req.LeftRev,
		RightRev: req.RightRev,
	}
	rows := diff.Compute(req.LeftText, req.RightText)
	rows, hunks := diff.GroupHunks(rows, source)

	rec := &Record{
		Source:    source,
		Rows:      rows,
		Hunks:     hunks,
		Checksum:  checksum(req),
		CreatedAt: time.Now().UTC(),
		Reused:    false,
	}
	s.records[req.ImportID] = rec
	s.order = append(s.order, req.ImportID)
	return rec, false, nil
}

// Get fetches one record.
func (s *Store) Get(importID string) (*Record, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	rec, ok := s.records[importID]
	return rec, ok
}

// List returns all records in import order.
func (s *Store) List() []*Record {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]*Record, 0, len(s.order))
	for _, id := range s.order {
		out = append(out, s.records[id])
	}
	return out
}

// SetHandled flips the handled flag of one hunk (unhandled-item queue).
func (s *Store) SetHandled(importID, hunkID string, handled bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.records[importID]
	if !ok {
		return fmt.Errorf("%w: import %q", ErrNotFound, importID)
	}
	for i := range rec.Hunks {
		if rec.Hunks[i].ID == hunkID {
			rec.Hunks[i].Handled = handled
			return nil
		}
	}
	return fmt.Errorf("%w: hunk %q", ErrNotFound, hunkID)
}

func checksum(req ImportRequest) string {
	h := sha256.New()
	fmt.Fprintf(h, "%s\x00%s\x00%s\x00%s\x00%s\x00%s\x00%s",
		req.ImportID, req.Session, req.File,
		req.LeftRev, req.RightRev, req.LeftText, req.RightText)
	return hex.EncodeToString(h.Sum(nil))[:16]
}
