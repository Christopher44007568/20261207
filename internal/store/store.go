package store

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"offlinequeue/internal/domain"
)

const StateFileName = "queue-state.json"
const AuditFileName = "audit.jsonl"

// Store persists the queue snapshot atomically and appends audit evidence.
type Store struct {
	dir       string
	statePath string
	auditPath string
	mu        sync.Mutex
	lastDisk  *domain.DiskReceipt
}

func New(dir string) (*Store, error) {
	if dir == "" {
		dir = "data"
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(abs, 0o755); err != nil {
		return nil, fmt.Errorf("create data directory: %w", err)
	}
	return &Store{
		dir:       abs,
		statePath: filepath.Join(abs, StateFileName),
		auditPath: filepath.Join(abs, AuditFileName),
	}, nil
}

func (s *Store) Dir() string       { return s.dir }
func (s *Store) StatePath() string { return s.statePath }
func (s *Store) AuditPath() string { return s.auditPath }

func (s *Store) LastDiskReceipt() *domain.DiskReceipt {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.lastDisk == nil {
		return nil
	}
	cp := *s.lastDisk
	return &cp
}

// LoadState reads the snapshot. A missing file is not an error.
func (s *Store) LoadState() (*domain.State, bool, error) {
	data, err := os.ReadFile(s.statePath)
	if errors.Is(err, os.ErrNotExist) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	var st domain.State
	if err := json.Unmarshal(data, &st); err != nil {
		return nil, false, fmt.Errorf("decode %s: %w", s.statePath, err)
	}
	info, statErr := os.Stat(s.statePath)
	sum := sha256.Sum256(data)
	receipt := &domain.DiskReceipt{
		Path:   s.statePath,
		Bytes:  int64(len(data)),
		SHA256: hex.EncodeToString(sum[:]),
		Synced: true,
	}
	if statErr == nil {
		receipt.SavedAt = info.ModTime()
	} else {
		receipt.SavedAt = time.Now()
	}
	s.mu.Lock()
	s.lastDisk = receipt
	s.mu.Unlock()
	return &st, true, nil
}

// SaveState writes a temp file, fsyncs it, renames it into place, and fsyncs
// the containing directory. The returned receipt is evidence of durable write.
func (s *Store) SaveState(st *domain.State) (*domain.DiskReceipt, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return nil, err
	}
	data = append(data, '\n')
	sum := sha256.Sum256(data)

	tmp, err := os.CreateTemp(s.dir, ".queue-state-*.tmp")
	if err != nil {
		return nil, fmt.Errorf("create temp snapshot: %w", err)
	}
	tmpName := tmp.Name()
	cleanup := func() { _ = os.Remove(tmpName) }

	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		cleanup()
		return nil, fmt.Errorf("write snapshot: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		cleanup()
		return nil, fmt.Errorf("fsync snapshot: %w", err)
	}
	if err := tmp.Close(); err != nil {
		cleanup()
		return nil, err
	}
	if err := os.Chmod(tmpName, 0o644); err != nil {
		cleanup()
		return nil, err
	}
	if err := os.Rename(tmpName, s.statePath); err != nil {
		cleanup()
		return nil, fmt.Errorf("replace snapshot: %w", err)
	}
	if err := syncDir(s.dir); err != nil {
		return nil, fmt.Errorf("fsync directory: %w", err)
	}

	receipt := &domain.DiskReceipt{
		Path:    s.statePath,
		Bytes:   int64(len(data)),
		SHA256:  hex.EncodeToString(sum[:]),
		SavedAt: time.Now().UTC(),
		Synced:  true,
	}
	s.lastDisk = receipt
	cp := *receipt
	return &cp, nil
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

// AppendAudit durably appends one JSONL audit record.
func (s *Store) AppendAudit(ev domain.AuditEvent) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	data, err := json.Marshal(ev)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(s.auditPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	if _, err := f.Write(append(data, '\n')); err != nil {
		return err
	}
	return f.Sync()
}

// ReadAudit returns chronological events, optionally limited to the latest n.
func (s *Store) ReadAudit(limit int) ([]domain.AuditEvent, error) {
	f, err := os.Open(s.auditPath)
	if errors.Is(err, os.ErrNotExist) {
		return []domain.AuditEvent{}, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()

	var events []domain.AuditEvent
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 1024*1024), 16*1024*1024)
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		var ev domain.AuditEvent
		if err := json.Unmarshal(line, &ev); err != nil {
			return nil, err
		}
		events = append(events, ev)
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	if limit > 0 && len(events) > limit {
		events = events[len(events)-limit:]
	}
	sort.SliceStable(events, func(i, j int) bool { return events[i].At.Before(events[j].At) })
	return events, nil
}
