package arbitration

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// ErrUnknownVersion is returned when a client asks for records newer than a
// version the service has never assigned.
var ErrUnknownVersion = errors.New("arbitration: unknown version")

// Store keeps every arbitration record in memory and appends each accepted
// record to a JSONL file so history survives a service restart.
type Store struct {
	mu      sync.Mutex
	records []Record
	byID    map[string]int
	byDedup map[string]string
	version int64
	path    string
	service string
	now     func() time.Time
}

// NewStore opens (or creates) the JSONL-backed store at path.
func NewStore(path, service string) (*Store, error) {
	s := &Store{
		byID:    make(map[string]int),
		byDedup: make(map[string]string),
		path:    path,
		service: service,
		now:     time.Now,
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	if err := s.load(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *Store) load() error {
	f, err := os.Open(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("open store: %w", err)
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		var rec Record
		if err := json.Unmarshal(line, &rec); err != nil {
			return fmt.Errorf("corrupt store line: %w", err)
		}
		s.index(rec)
	}
	return scanner.Err()
}

func (s *Store) index(rec Record) {
	s.byID[rec.ID] = len(s.records)
	if rec.DedupKey != "" {
		s.byDedup[rec.DedupKey] = rec.ID
	}
	s.records = append(s.records, rec)
	if rec.Version > s.version {
		s.version = rec.Version
	}
}

// Accept stores a decision. When the same dedup key was already recorded the
// existing record is returned unchanged so repeated commands cannot produce a
// second verdict or a second track start.
func (s *Store) Accept(d Decision) (Response, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now().UTC()
	if d.DedupKey != "" {
		if id, ok := s.byDedup[d.DedupKey]; ok {
			if idx, found := s.byID[id]; found {
				return Response{
					Record:       s.records[idx],
					ServiceName:  s.service,
					ResponseTime: now,
				}, false
			}
		}
	}

	s.version++
	rec := Record{
		ID:           d.ID,
		TrackID:      d.TrackID,
		TrackVersion: d.TrackVersion,
		Command:      d.Command,
		Source:       d.Source,
		Verdict:      d.Verdict,
		Reason:       d.Reason,
		ClientTime:   d.ClientTime,
		ServerTime:   now,
		Version:      s.version,
		DedupKey:     d.DedupKey,
	}
	if err := s.appendLocked(rec); err != nil {
		s.version--
		return Response{}, false
	}
	s.index(rec)
	return Response{Record: rec, ServiceName: s.service, ResponseTime: now}, true
}

func (s *Store) appendLocked(rec Record) error {
	f, err := os.OpenFile(s.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return fmt.Errorf("open store for append: %w", err)
	}
	defer f.Close()
	enc := json.NewEncoder(f)
	if err := enc.Encode(rec); err != nil {
		return fmt.Errorf("append record: %w", err)
	}
	return nil
}

// Since returns records with version strictly greater than after.
func (s *Store) Since(after int64) (ListResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if after > s.version {
		return ListResponse{}, ErrUnknownVersion
	}
	out := make([]Record, 0)
	for _, rec := range s.records {
		if rec.Version > after {
			out = append(out, rec)
		}
	}
	return ListResponse{
		ServiceName:  s.service,
		ResponseTime: s.now().UTC(),
		Latest:       s.version,
		Records:      out,
	}, nil
}

// LatestVersion reports the highest assigned record version.
func (s *Store) LatestVersion() int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.version
}
