package simulator

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"sync"
	"time"
)

var (
	ErrUnknownSession = errors.New("simulator: unknown or closed session")
	ErrBadScenario    = errors.New("simulator: unsupported scenario")
)

type session struct {
	id       string
	scenario string
	seq      int
	closed   bool
}

// Simulator 管理测试会话并为每个会话逐帧生成互不重复的采样。
// 所有方法对并发调用安全：并发修改不会让一次失败的采样被伪装成完整结果。
type Simulator struct {
	mu       sync.Mutex
	sessions map[string]*session
	now      func() time.Time
}

func New() *Simulator {
	return &Simulator{
		sessions: make(map[string]*session),
		now:      time.Now,
	}
}

func newID() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("s-%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(buf)
}

func validScenario(scenario string) bool {
	for _, name := range scenarios {
		if name == scenario {
			return true
		}
	}
	return false
}

// StartSession 创建新会话；切换页面前端会先结束旧会话再调用这里。
func (s *Simulator) StartSession(scenario string) (StartResponse, error) {
	if !validScenario(scenario) {
		return StartResponse{}, fmt.Errorf("%w: %q", ErrBadScenario, scenario)
	}
	id := newID()
	s.mu.Lock()
	s.sessions[id] = &session{id: id, scenario: scenario}
	s.mu.Unlock()
	return StartResponse{Status: "started", SessionID: id, Scenario: scenario}, nil
}

// EndSession 结束会话；对未知或已结束的会话返回 ErrUnknownSession。
func (s *Simulator) EndSession(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	sess, ok := s.sessions[id]
	if !ok || sess.closed {
		return ErrUnknownSession
	}
	sess.closed = true
	delete(s.sessions, id)
	return nil
}

// NextSample 返回同一会话的下一帧。Seq 严格递增，绝不重复返回上一帧。
func (s *Simulator) NextSample(id string) (SampleResponse, error) {
	s.mu.Lock()
	sess, ok := s.sessions[id]
	if !ok || sess.closed {
		s.mu.Unlock()
		return SampleResponse{Status: "error", Reason: ErrUnknownSession.Error()}, ErrUnknownSession
	}
	sess.seq++
	seq := sess.seq
	scenario := sess.scenario
	now := s.now()
	s.mu.Unlock()

	frame := buildFrame(seq, now.UnixMilli(), scenario)
	return SampleResponse{
		Status:    "sampling",
		SessionID: id,
		Seq:       seq,
		Frame:     &frame,
	}, nil
}

// ActiveSessions 返回当前未结束的会话数量，仅供测试与健康检查使用。
func (s *Simulator) ActiveSessions() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.sessions)
}
