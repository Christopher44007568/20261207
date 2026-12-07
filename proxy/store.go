package main

import (
	"sort"
	"sync"
	"time"
)

// CallRecord 按调用先后保存的请求记录，可用于回放同一结果。
type CallRecord struct {
	Seq            int       `json:"seq"`
	Task           string    `json:"task"`
	Input          string    `json:"input"`
	IdempotencyKey string    `json:"idempotencyKey"`
	Mode           string    `json:"mode"` // execute / replay / duplicate-blocked / failure
	Status         int       `json:"status"`
	Response       string    `json:"response"`
	At             time.Time `json:"at"`
}

// ReplayEntry 每个 (任务, 输入) 的最近一次成功响应，供回放复用。
type ReplayEntry struct {
	Status   int
	Response string
}

// Store 线程安全地维护调用记录、幂等表与回放表。
type Store struct {
	mu sync.Mutex

	seq      int
	records  []CallRecord
	replays  map[string]ReplayEntry
	idempot  map[string]ReplayEntry
	failNext map[string]int // task -> 剩余强制失败次数
}

func NewStore() *Store {
	return &Store{
		replays:  make(map[string]ReplayEntry),
		idempot:  make(map[string]ReplayEntry),
		failNext: make(map[string]int),
	}
}

func replayKey(task, input string) string { return task + "\x00" + input }

// AppendRecord 按调用先后追加记录。
func (s *Store) AppendRecord(rec CallRecord) CallRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq++
	rec.Seq = s.seq
	if rec.At.IsZero() {
		rec.At = time.Now()
	}
	s.records = append(s.records, rec)
	return rec
}

// SaveReplay 保存可回放的成功结果。
func (s *Store) SaveReplay(task, input string, status int, response string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.replays[replayKey(task, input)] = ReplayEntry{Status: status, Response: response}
}

func (s *Store) LookupReplay(task, input string) (ReplayEntry, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	entry, ok := s.replays[replayKey(task, input)]
	return entry, ok
}

// FirstExecution 标记幂等键：首次返回 true；重试同一键返回缓存结果且 false，
// 因此重试不会产生第二次副作用。
func (s *Store) FirstExecution(key string) (ReplayEntry, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if entry, ok := s.idempot[key]; ok {
		return entry, false
	}
	return ReplayEntry{}, true
}

func (s *Store) SaveIdempotency(key string, status int, response string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.idempot[key] = ReplayEntry{Status: status, Response: response}
}

// ArmFailure 安排某任务接下来 n 次执行返回失败，用于失败重算联调。
func (s *Store) ArmFailure(task string, n int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.failNext[task] = s.failNext[task] + n
}

func (s *Store) ConsumeFailure(task string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.failNext[task] > 0 {
		s.failNext[task]--
		return true
	}
	return false
}

// Records 返回按调用先后排列的记录副本。
func (s *Store) Records() []CallRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]CallRecord, len(s.records))
	copy(out, s.records)
	return out
}

func (s *Store) Reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq = 0
	s.records = nil
	s.replays = make(map[string]ReplayEntry)
	s.idempot = make(map[string]ReplayEntry)
	s.failNext = make(map[string]int)
}

// Snapshot 用于测试断言。
func (s *Store) Snapshot() (records []CallRecord, replayCount, idempotencyCount int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]CallRecord, len(s.records))
	copy(out, s.records)
	sort.Slice(out, func(i, j int) bool { return out[i].Seq < out[j].Seq })
	return out, len(s.replays), len(s.idempot)
}
