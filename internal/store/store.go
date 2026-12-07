// Package store is the local, file-backed data store for debugger tasks,
// imported old-data bundles and replay runs. It has no network dependencies
// and persists everything under the configured local data directory.
package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"slot-bubble-debugger/internal/version"
)

// TaskRecord is one debugger task. Reruns of imported/old data always create a
// fresh TaskRecord with a new task number and a source linkage.
type TaskRecord struct {
	TaskNo        string          `json:"taskNo"`
	Kind          string          `json:"kind"` // live-capture | rerun
	Title         string          `json:"title,omitempty"`
	SourceTaskNo  string          `json:"sourceTaskNo,omitempty"`
	ImportID      string          `json:"importId,omitempty"`
	SchemaVersion int             `json:"schemaVersion"`
	VersionCheck  *version.Report `json:"versionCheck,omitempty"`
	Status        string          `json:"status"` // ready | completed
	CreatedAt     time.Time       `json:"createdAt"`
	Session       json.RawMessage `json:"session,omitempty"`
	Runs          []RunRecord     `json:"runs"`
}

// RunRecord is one replay execution attached to a task.
type RunRecord struct {
	RunID       string          `json:"runId"`
	TaskNo      string          `json:"taskNo"`
	StartedAt   time.Time       `json:"startedAt"`
	FinishedAt  time.Time       `json:"finishedAt"`
	ReplayOrder []string        `json:"replayOrder"`
	Steps       int             `json:"steps"`
	Executed    int             `json:"executed"`
	Skipped     int             `json:"skipped"`
	Summary     string          `json:"summary"`
	Result      json.RawMessage `json:"result,omitempty"`
}

// ImportRecord stores a normalized imported bundle.
type ImportRecord struct {
	ImportID      string          `json:"importId"`
	FileName      string          `json:"fileName,omitempty"`
	SourceVersion int             `json:"sourceVersion"`
	VersionCheck  version.Report  `json:"versionCheck"`
	Migrated      bool            `json:"migrated"`
	CreatedAt     time.Time       `json:"createdAt"`
	Bundle        json.RawMessage `json:"bundle"`
}

type diskData struct {
	TaskDate  string          `json:"taskDate"`
	TaskSeq   int             `json:"taskSeq"`
	ImportSeq int             `json:"importSeq"`
	RunSeq    int             `json:"runSeq"`
	Tasks     []*TaskRecord   `json:"tasks"`
	Imports   []*ImportRecord `json:"imports"`
}

// Store is a mutex-protected JSON file store.
type Store struct {
	mu   sync.Mutex
	path string
	data diskData
}

// Open loads (or creates) the store at dataDir/store.json.
func Open(dataDir string) (*Store, error) {
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	s := &Store{path: filepath.Join(dataDir, "store.json")}
	raw, err := os.ReadFile(s.path)
	switch {
	case err == nil:
		if err := json.Unmarshal(raw, &s.data); err != nil {
			return nil, fmt.Errorf("parse store: %w", err)
		}
	case errors.Is(err, os.ErrNotExist):
		s.data = diskData{}
	default:
		return nil, fmt.Errorf("read store: %w", err)
	}
	if s.data.Tasks == nil {
		s.data.Tasks = []*TaskRecord{}
	}
	if s.data.Imports == nil {
		s.data.Imports = []*ImportRecord{}
	}
	return s, nil
}

// TaskNumber formats the daily sequence task number, e.g. SBD-20261207-0001.
func TaskNumber(now time.Time, seq int) string {
	return fmt.Sprintf("SBD-%s-%04d", now.Format("20060102"), seq)
}

// NextTaskNo allocates and persists a new task number. The clock is injectable
// via now for deterministic tests.
func (s *Store) NextTaskNo(now time.Time) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	date := now.Format("20060102")
	if s.data.TaskDate != date {
		s.data.TaskDate = date
		s.data.TaskSeq = 0
	}
	s.data.TaskSeq++
	no := TaskNumber(now, s.data.TaskSeq)
	if err := s.persistLocked(); err != nil {
		return "", err
	}
	return no, nil
}

// CreateTask persists a new task record with an already-allocated number.
func (s *Store) CreateTask(t *TaskRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if t.CreatedAt.IsZero() {
		t.CreatedAt = time.Now().UTC()
	}
	if t.Runs == nil {
		t.Runs = []RunRecord{}
	}
	s.data.Tasks = append(s.data.Tasks, t)
	return s.persistLocked()
}

// AddImport persists an import record and returns its ID.
func (s *Store) AddImport(rec *ImportRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data.ImportSeq++
	rec.ImportID = fmt.Sprintf("IMP-%04d", s.data.ImportSeq)
	if rec.CreatedAt.IsZero() {
		rec.CreatedAt = time.Now().UTC()
	}
	s.data.Imports = append(s.data.Imports, rec)
	return s.persistLocked()
}

// GetTask returns a task by number.
func (s *Store) GetTask(no string) (*TaskRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, t := range s.data.Tasks {
		if t.TaskNo == no {
			cp := *t
			return &cp, nil
		}
	}
	return nil, ErrNotFound
}

// GetImport returns an import record by ID.
func (s *Store) GetImport(id string) (*ImportRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, r := range s.data.Imports {
		if r.ImportID == id {
			cp := *r
			return &cp, nil
		}
	}
	return nil, ErrNotFound
}

// AddRun appends a replay run to a task and marks it completed.
func (s *Store) AddRun(taskNo string, run RunRecord) (*RunRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, t := range s.data.Tasks {
		if t.TaskNo != taskNo {
			continue
		}
		s.data.RunSeq++
		run.RunID = fmt.Sprintf("RUN-%04d", s.data.RunSeq)
		run.TaskNo = taskNo
		if run.StartedAt.IsZero() {
			run.StartedAt = time.Now().UTC()
		}
		if run.FinishedAt.IsZero() {
			run.FinishedAt = time.Now().UTC()
		}
		t.Runs = append(t.Runs, run)
		t.Status = "completed"
		if err := s.persistLocked(); err != nil {
			return nil, err
		}
		cp := run
		return &cp, nil
	}
	return nil, ErrNotFound
}

// Snapshot is a read-only summary of the store for the initial page state.
type Snapshot struct {
	Tasks   []*TaskRecord   `json:"tasks"`
	Imports []*ImportRecord `json:"imports"`
}

// Snapshot returns recent tasks (newest first) and imports (newest first).
func (s *Store) Snapshot() Snapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	tasks := make([]*TaskRecord, len(s.data.Tasks))
	copy(tasks, s.data.Tasks)
	sort.Slice(tasks, func(i, j int) bool { return tasks[i].CreatedAt.After(tasks[j].CreatedAt) })
	if len(tasks) > 20 {
		tasks = tasks[:20]
	}
	imports := make([]*ImportRecord, len(s.data.Imports))
	copy(imports, s.data.Imports)
	sort.Slice(imports, func(i, j int) bool { return imports[i].CreatedAt.After(imports[j].CreatedAt) })
	if len(imports) > 20 {
		imports = imports[:20]
	}
	return Snapshot{Tasks: tasks, Imports: imports}
}

// ErrNotFound is returned when a referenced record does not exist.
var ErrNotFound = errors.New("record not found")

func (s *Store) persistLocked() error {
	raw, err := json.MarshalIndent(s.data, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return fmt.Errorf("write store temp: %w", err)
	}
	if err := os.Rename(tmp, s.path); err != nil {
		return fmt.Errorf("replace store: %w", err)
	}
	return nil
}
