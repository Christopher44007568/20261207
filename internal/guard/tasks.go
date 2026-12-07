package guard

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// Task statuses.
const (
	TaskRunning   = "running"
	TaskCanceled  = "canceled"
	TaskCompleted = "completed"
)

// Task errors mapped to HTTP status codes by the server layer.
var (
	ErrTaskNotFound     = errors.New("task not found")
	ErrTaskTerminal     = errors.New("task already completed")
	ErrTaskNotCanceled  = errors.New("task is not canceled; resume only applies to canceled tasks")
	ErrTaskCanceledFlow = errors.New("task was canceled; resume it before staging more records")
)

// StagedRecord is one checkpoint/metric record kept while a flow task runs.
// TaskID is stamped by the store on every record so staged data always carries
// the task identity, including records produced before a cancellation.
type StagedRecord struct {
	Seq        int            `json:"seq"`
	TaskID     string         `json:"taskId"`
	RunVersion int64          `json:"runVersion"`
	Kind       string         `json:"kind"`
	Payload    map[string]any `json:"payload,omitempty"`
	StagedAt   time.Time      `json:"stagedAt"`
}

// TaskEvent is an audit entry in the task history.
type TaskEvent struct {
	At     time.Time `json:"at"`
	Type   string    `json:"type"`
	Detail string    `json:"detail,omitempty"`
}

// FlowTask is a cancellable 大表格滚动性能 flow (for example a measurement
// scan). Its staged records survive cancellation and the same TaskID is reused
// when the task is resumed.
type FlowTask struct {
	ID          string         `json:"taskId"`
	Kind        string         `json:"kind"`
	Status      string         `json:"status"`
	Total       int            `json:"total"`
	Cursor      int            `json:"cursor"`
	RunVersion  int64          `json:"runVersion"`
	Staged      []StagedRecord `json:"staged"`
	History     []TaskEvent    `json:"history"`
	CreatedAt   time.Time      `json:"createdAt"`
	UpdatedAt   time.Time      `json:"updatedAt"`
	CanceledAt  *time.Time     `json:"canceledAt,omitempty"`
	ResumedAt   *time.Time     `json:"resumedAt,omitempty"`
	CompletedAt *time.Time     `json:"completedAt,omitempty"`
}

// StagedView is the identity-focused projection returned by the staged
// records endpoint.
type StagedView struct {
	TaskID  string         `json:"taskId"`
	Status  string         `json:"status"`
	Cursor  int            `json:"cursor"`
	Total   int            `json:"total"`
	Records []StagedRecord `json:"records"`
}

// TaskStore is the persistence boundary for flow tasks. MemoryTaskStore is
// used by tests and the in-process engine; FileTaskStore adds durable
// resume across server restarts.
type TaskStore interface {
	Create(kind string, total int, runVersion int64) *FlowTask
	Get(id string) (*FlowTask, error)
	List() []*FlowTask
	Advance(id string, count int) (*FlowTask, error)
	Stage(id string, kind string, payloads []map[string]any) (*FlowTask, error)
	Cancel(id string) (*FlowTask, error)
	Resume(id string) (*FlowTask, error)
}

// MemoryTaskStore keeps tasks in memory.
type MemoryTaskStore struct {
	mu    sync.Mutex
	tasks map[string]*FlowTask
	seq   int
}

// NewMemoryTaskStore creates an empty in-memory store.
func NewMemoryTaskStore() *MemoryTaskStore {
	return &MemoryTaskStore{tasks: map[string]*FlowTask{}}
}

func (s *MemoryTaskStore) Create(kind string, total int, runVersion int64) *FlowTask {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq++
	now := time.Now()
	task := &FlowTask{
		ID:         fmt.Sprintf("task-%04d", s.seq),
		Kind:       kind,
		Status:     TaskRunning,
		Total:      total,
		RunVersion: runVersion,
		Staged:     []StagedRecord{},
		History:    []TaskEvent{{At: now, Type: "created", Detail: fmt.Sprintf("kind=%s total=%d", kind, total)}},
		CreatedAt:  now,
		UpdatedAt:  now,
	}
	s.tasks[task.ID] = task
	return cloneTask(task)
}

func (s *MemoryTaskStore) Get(id string) (*FlowTask, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	task, ok := s.tasks[id]
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrTaskNotFound, id)
	}
	return cloneTask(task), nil
}

func (s *MemoryTaskStore) List() []*FlowTask {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*FlowTask, 0, len(s.tasks))
	for _, task := range s.tasks {
		out = append(out, cloneTask(task))
	}
	return out
}

func (s *MemoryTaskStore) Advance(id string, count int) (*FlowTask, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	task, ok := s.tasks[id]
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrTaskNotFound, id)
	}
	if err := ensureStagingAllowed(task); err != nil {
		return nil, err
	}
	if count <= 0 {
		count = 1
	}
	remaining := task.Total - task.Cursor
	if count > remaining {
		count = remaining
	}
	for i := 0; i < count; i++ {
		task.Cursor++
		task.Staged = append(task.Staged, newStagedRecord(task, task.Cursor, "performance-sample", map[string]any{
			"cursor":         task.Cursor,
			"renderCalls":    20 + task.Cursor*7,
			"visibleNodes":   18 + task.Cursor%6,
			"inputLatencyMs": float64(6 + task.Cursor%11),
		}))
	}
	now := time.Now()
	task.UpdatedAt = now
	task.History = append(task.History, TaskEvent{At: now, Type: "advanced", Detail: fmt.Sprintf("cursor=%d", task.Cursor)})
	if task.Cursor >= task.Total && task.Total > 0 {
		task.Status = TaskCompleted
		task.CompletedAt = &now
		task.History = append(task.History, TaskEvent{At: now, Type: "completed"})
	}
	return cloneTask(task), nil
}

func (s *MemoryTaskStore) Stage(id string, kind string, payloads []map[string]any) (*FlowTask, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	task, ok := s.tasks[id]
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrTaskNotFound, id)
	}
	if err := ensureStagingAllowed(task); err != nil {
		return nil, err
	}
	if kind == "" {
		kind = "checkpoint"
	}
	for _, payload := range payloads {
		task.Cursor++
		task.Staged = append(task.Staged, newStagedRecord(task, task.Cursor, kind, payload))
	}
	now := time.Now()
	task.UpdatedAt = now
	task.History = append(task.History, TaskEvent{At: now, Type: "staged", Detail: fmt.Sprintf("added=%d cursor=%d", len(payloads), task.Cursor)})
	if task.Total > 0 && task.Cursor >= task.Total && task.Status == TaskRunning {
		task.Status = TaskCompleted
		task.CompletedAt = &now
		task.History = append(task.History, TaskEvent{At: now, Type: "completed"})
	}
	return cloneTask(task), nil
}

func (s *MemoryTaskStore) Cancel(id string) (*FlowTask, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	task, ok := s.tasks[id]
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrTaskNotFound, id)
	}
	if task.Status == TaskCompleted {
		return nil, fmt.Errorf("%w: %s", ErrTaskTerminal, id)
	}
	if task.Status == TaskCanceled {
		return cloneTask(task), nil
	}
	now := time.Now()
	task.Status = TaskCanceled
	task.CanceledAt = &now
	task.UpdatedAt = now
	task.History = append(task.History, TaskEvent{At: now, Type: "canceled", Detail: fmt.Sprintf("staged=%d", len(task.Staged))})
	return cloneTask(task), nil
}

func (s *MemoryTaskStore) Resume(id string) (*FlowTask, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	task, ok := s.tasks[id]
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrTaskNotFound, id)
	}
	if task.Status != TaskCanceled {
		return nil, fmt.Errorf("%w: status=%s", ErrTaskNotCanceled, task.Status)
	}
	now := time.Now()
	task.Status = TaskRunning
	task.ResumedAt = &now
	task.UpdatedAt = now
	task.History = append(task.History, TaskEvent{At: now, Type: "resumed", Detail: fmt.Sprintf("from-cursor=%d", task.Cursor)})
	return cloneTask(task), nil
}

func ensureStagingAllowed(task *FlowTask) error {
	switch task.Status {
	case TaskCanceled:
		return fmt.Errorf("%w: %s", ErrTaskCanceledFlow, task.ID)
	case TaskCompleted:
		return fmt.Errorf("%w: %s", ErrTaskTerminal, task.ID)
	default:
		return nil
	}
}

func newStagedRecord(task *FlowTask, seq int, kind string, payload map[string]any) StagedRecord {
	if payload == nil {
		payload = map[string]any{}
	}
	return StagedRecord{
		Seq:        seq,
		TaskID:     task.ID,
		RunVersion: task.RunVersion,
		Kind:       kind,
		Payload:    payload,
		StagedAt:   time.Now(),
	}
}

// cloneTask returns a deep-ish copy so callers cannot mutate store state
// through a returned pointer.
func cloneTask(task *FlowTask) *FlowTask {
	clone := *task
	clone.Staged = append([]StagedRecord(nil), task.Staged...)
	clone.History = append([]TaskEvent(nil), task.History...)
	if task.CanceledAt != nil {
		t := *task.CanceledAt
		clone.CanceledAt = &t
	}
	if task.ResumedAt != nil {
		t := *task.ResumedAt
		clone.ResumedAt = &t
	}
	if task.CompletedAt != nil {
		t := *task.CompletedAt
		clone.CompletedAt = &t
	}
	return &clone
}

// FileTaskStore persists tasks as JSON after every mutation so a canceled
// task's identity-stamped staged records survive a process restart and the
// flow can be resumed against the same task identity.
type FileTaskStore struct {
	mu   sync.Mutex
	path string
	mem  *MemoryTaskStore
}

// NewFileTaskStore loads (or creates) the store at path.
func NewFileTaskStore(path string) (*FileTaskStore, error) {
	store := &FileTaskStore{path: path, mem: NewMemoryTaskStore()}
	if raw, err := os.ReadFile(path); err == nil {
		var snapshot struct {
			Seq   int         `json:"seq"`
			Tasks []*FlowTask `json:"tasks"`
		}
		if err := json.Unmarshal(raw, &snapshot); err != nil {
			return nil, fmt.Errorf("parse task store %s: %w", path, err)
		}
		store.mem.seq = snapshot.Seq
		for _, task := range snapshot.Tasks {
			store.mem.tasks[task.ID] = task
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if dir := filepath.Dir(path); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, err
		}
	}
	return store, nil
}

func (s *FileTaskStore) persistLocked() error {
	snapshot := struct {
		Seq   int         `json:"seq"`
		Tasks []*FlowTask `json:"tasks"`
	}{Seq: s.mem.seq, Tasks: s.mem.List()}
	raw, err := json.MarshalIndent(snapshot, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func (s *FileTaskStore) Create(kind string, total int, runVersion int64) *FlowTask {
	s.mu.Lock()
	defer s.mu.Unlock()
	task := s.mem.Create(kind, total, runVersion)
	_ = s.persistLocked()
	return task
}

func (s *FileTaskStore) Get(id string) (*FlowTask, error) { return s.mem.Get(id) }
func (s *FileTaskStore) List() []*FlowTask                { return s.mem.List() }

func (s *FileTaskStore) Advance(id string, count int) (*FlowTask, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	task, err := s.mem.Advance(id, count)
	if err != nil {
		return nil, err
	}
	_ = s.persistLocked()
	return task, nil
}

func (s *FileTaskStore) Stage(id, kind string, payloads []map[string]any) (*FlowTask, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	task, err := s.mem.Stage(id, kind, payloads)
	if err != nil {
		return nil, err
	}
	_ = s.persistLocked()
	return task, nil
}

func (s *FileTaskStore) Cancel(id string) (*FlowTask, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	task, err := s.mem.Cancel(id)
	if err != nil {
		return nil, err
	}
	_ = s.persistLocked()
	return task, nil
}

func (s *FileTaskStore) Resume(id string) (*FlowTask, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	task, err := s.mem.Resume(id)
	if err != nil {
		return nil, err
	}
	_ = s.persistLocked()
	return task, nil
}

// StagedViewOf projects a task into its staged-record view.
func StagedViewOf(task *FlowTask) StagedView {
	records := task.Staged
	if records == nil {
		records = []StagedRecord{}
	}
	return StagedView{TaskID: task.ID, Status: task.Status, Cursor: task.Cursor, Total: task.Total, Records: records}
}
