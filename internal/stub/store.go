package stub

import (
	"sync"
	"time"

	"keyannot/internal/dataset"
)

// SubmitRequest 是单条标注提交。OpID 是前端为“某次尝试”生成的幂等键；
// 同一 OpID 重放返回原结果（Reused=true），失败后续跑会为失败项生成新 OpID。
type SubmitRequest struct {
	OpID     string `json:"opId"`
	RunID    string `json:"runId,omitempty"`
	SampleID string `json:"sampleId"`
	LabelID  string `json:"labelId"`
	Revision int    `json:"revision"`
	Attempt  int    `json:"attempt,omitempty"`
}

// Outcome 是单条提交的桩结果，成功与失败都保留完整字段以便前端分类。
type Outcome struct {
	OpID        string    `json:"opId"`
	RunID       string    `json:"runId,omitempty"`
	SampleID    string    `json:"sampleId"`
	LabelID     string    `json:"labelId"`
	Revision    int       `json:"revision"`
	Status      string    `json:"status"` // success | failed
	Reused      bool      `json:"reused"`
	Attempt     int       `json:"attempt"`
	Code        string    `json:"code,omitempty"`
	Message     string    `json:"message,omitempty"`
	Stub        bool      `json:"stub"`
	ProcessedAt time.Time `json:"processedAt"`
}

// Store 是并发安全的内存桩存储：幂等结果、每样本尝试次数、假成功记录。
type Store struct {
	mu       sync.Mutex
	cfg      Config
	ops      map[string]Outcome
	attempts map[string]int
	accepted []Outcome
	now      func() time.Time
	wait     func(time.Duration)
}

// NewStore 创建桩存储；latency 由配置控制，wait 可在测试中替换。
func NewStore(cfg Config) *Store {
	norm, _ := cfg.Normalize()
	return &Store{
		cfg:      norm,
		ops:      make(map[string]Outcome),
		attempts: make(map[string]int),
		now:      time.Now,
		wait:     time.Sleep,
	}
}

// Config 返回当前策略副本。
func (s *Store) Config() Config {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cfg
}

// UpdateConfig 切换故障策略；不清空幂等记录，便于同一会话内演练“失败→改策略→续跑”。
func (s *Store) UpdateConfig(cfg Config) (Config, error) {
	norm, err := cfg.Normalize()
	if err != nil {
		return Config{}, err
	}
	s.mu.Lock()
	s.cfg = norm
	s.mu.Unlock()
	return norm, nil
}

// Reset 清空全部桩状态（测试与“重置联调环境”使用）。
func (s *Store) Reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ops = make(map[string]Outcome)
	s.attempts = make(map[string]int)
	s.accepted = nil
}

// Accepted 返回桩已“接受”的假提交记录副本，用于前后端对账；这些记录不写入任何真实系统。
func (s *Store) Accepted() []Outcome {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Outcome, len(s.accepted))
	copy(out, s.accepted)
	return out
}

// Process 处理一条提交，保证同一 OpID 的重放复用原结果。
func (s *Store) Process(req SubmitRequest) Outcome {
	if req.OpID == "" {
		req.OpID = "op-" + req.SampleID + "-" + itoa(s.now().UnixNano())
	}

	s.mu.Lock()
	if cached, ok := s.ops[req.OpID]; ok {
		s.mu.Unlock()
		cached.Reused = true
		return cached
	}
	cfg := s.cfg
	if dataset.LabelByID(req.LabelID) == nil {
		s.mu.Unlock()
		return s.storeOutcome(req, 0, decision{
			fail: true, code: CodeInvalidLabel, message: "接口桩：未知标签 " + req.LabelID,
		})
	}
	s.attempts[req.SampleID]++
	attempt := s.attempts[req.SampleID]
	s.mu.Unlock()

	if cfg.LatencyMS > 0 {
		s.wait(time.Duration(cfg.LatencyMS) * time.Millisecond)
	}

	d := decide(cfg, req.SampleID, attempt)
	return s.storeOutcome(req, attempt, d)
}

func (s *Store) storeOutcome(req SubmitRequest, attempt int, d decision) Outcome {
	status := "success"
	if d.fail {
		status = "failed"
	}
	out := Outcome{
		OpID: req.OpID, RunID: req.RunID, SampleID: req.SampleID,
		LabelID: req.LabelID, Revision: req.Revision, Status: status,
		Attempt: attempt, Code: d.code, Message: d.message, Stub: true,
		ProcessedAt: s.now(),
	}
	s.mu.Lock()
	// 并发下同 OpID 可能已被另一调用写入：以先完成的结果为准并标记复用。
	if existing, ok := s.ops[req.OpID]; ok {
		s.mu.Unlock()
		existing.Reused = true
		return existing
	}
	s.ops[req.OpID] = out
	if status == "success" {
		s.accepted = append(s.accepted, out)
	}
	s.mu.Unlock()
	return out
}

func itoa(n int64) string {
	if n == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}
