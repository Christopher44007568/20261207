package session

import (
	"errors"
	"fmt"
	"sync"
	"time"

	"timeline/internal/timeline"
)

// 环节状态约定：
// open                已创建，资源只服务本环节
// writeback_pending   后台数据已写回，等待用户确认（禁止标记成功）
// confirmed           用户已确认，环节成功
// closed              环节关闭，本轮资源已撤掉
const (
	StatusOpen             = "open"
	StatusWritebackPending = "writeback_pending"
	StatusConfirmed        = "confirmed"
	StatusClosed           = "closed"
)

var ErrNotFound = errors.New("session not found")

// Session 表示一次“横向时环节”。资源（tick、cancel 通道、视口草稿）
// 仅在环节存活期间保留，Close 后全部释放。
type Session struct {
	ID         string
	Entry      string
	Viewport   timeline.Query
	Status     string
	DraftEvent *timeline.Event
	CreatedAt  time.Time
	WriteAt    time.Time
	ConfirmAt  time.Time
	ClosedAt   time.Time

	cancel chan struct{}
	once   sync.Once
}

// Done 在环节关闭时关闭，用于终止后台任务。
func (s *Session) Done() <-chan struct{} { return s.cancel }

// Manager 管理并行入口创建的多个环节。
type Manager struct {
	mu       sync.Mutex
	sessions map[string]*Session
	store    *timeline.Store
	seq      int
}

func NewManager(store *timeline.Store) *Manager {
	return &Manager{sessions: map[string]*Session{}, store: store}
}

// Open 为某个入口创建独立环节；不同入口可并行持有各自环节。
func (m *Manager) Open(entry string, q timeline.Query) *Session {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.seq++
	s := &Session{
		ID:        fmt.Sprintf("sess-%d-%d", time.Now().UnixNano(), m.seq),
		Entry:     entry,
		Viewport:  q,
		Status:    StatusOpen,
		CreatedAt: time.Now(),
		cancel:    make(chan struct{}),
	}
	m.sessions[s.ID] = s
	return s
}

func (m *Manager) Get(id string) (*Session, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.sessions[id]
	if !ok {
		return nil, ErrNotFound
	}
	return s, nil
}

// Writeback 执行后台数据写回。写回完成只进入待确认状态，
// 在用户 Confirm 之前环节绝不是成功状态。
func (m *Manager) Writeback(id string, ev timeline.Event) (*Session, error) {
	m.mu.Lock()
	s, ok := m.sessions[id]
	if !ok {
		m.mu.Unlock()
		return nil, ErrNotFound
	}
	if s.Status == StatusClosed {
		m.mu.Unlock()
		return nil, errors.New("session closed; resources already released")
	}
	draft := ev
	s.DraftEvent = &draft
	m.mu.Unlock()

	// 模拟后台写回；若环节在途中关闭则放弃，不落库。
	select {
	case <-s.Done():
		return nil, errors.New("writeback aborted: session closed before completion")
	case <-time.After(50 * time.Millisecond):
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if s.Status == StatusClosed {
		return nil, errors.New("writeback aborted: session closed before completion")
	}
	m.store.Upsert(draft)
	s.Status = StatusWritebackPending
	s.WriteAt = time.Now()
	return s, nil
}

// Confirm 由用户显式确认后调用，环节才标记为成功。
func (m *Manager) Confirm(id string) (*Session, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.sessions[id]
	if !ok {
		return nil, ErrNotFound
	}
	if s.Status != StatusWritebackPending {
		return nil, fmt.Errorf("cannot confirm in status %q", s.Status)
	}
	s.Status = StatusConfirmed
	s.ConfirmAt = time.Now()
	return s, nil
}

// Close 撤掉只服务本轮的资源：停止后台 tick、释放草稿与视口状态。
func (m *Manager) Close(id string) error {
	m.mu.Lock()
	s, ok := m.sessions[id]
	if !ok {
		m.mu.Unlock()
		return nil // 幂等：资源已撤掉即视为关闭完成
	}
	if s.Status == StatusClosed {
		m.mu.Unlock()
		return nil
	}
	s.once.Do(func() { close(s.cancel) })
	s.Status = StatusClosed
	s.ClosedAt = time.Now()
	s.DraftEvent = nil
	s.Viewport = timeline.Query{}
	delete(m.sessions, id)
	m.mu.Unlock()
	return nil
}

// ActiveCount 用于并行入口观测与测试。
func (m *Manager) ActiveCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.sessions)
}
