package cachepreview

import (
	"sync"
	"time"
)

// Manager 管理缓存清理预览会话与执行事务。
type Manager struct {
	mu       sync.Mutex
	store    *Store
	now      func() time.Time
	sessions map[string]*Session
}

// NewManager 创建预览管理器。
func NewManager(store *Store) *Manager {
	return &Manager{
		store:    store,
		now:      time.Now,
		sessions: make(map[string]*Session),
	}
}

// SetClock 注入时钟，主要用于确定性测试。
func (m *Manager) SetClock(clock func() time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if clock != nil {
		m.now = clock
	}
}

// Scan 从当前缓存索引生成新的可预期预览会话。
func (m *Manager) Scan() Preview {
	m.mu.Lock()
	now := m.now
	m.mu.Unlock()

	preview := BuildPreview(m.store.ActiveRecords(), "", now(), false)

	m.mu.Lock()
	m.sessions[preview.PreviewID] = &Session{Preview: preview}
	m.mu.Unlock()
	return preview
}

// Import 导入旧数据或重放当前预览，并保存为可查询会话。
func (m *Manager) Import(raw []byte) (Preview, error) {
	m.mu.Lock()
	now := m.now
	m.mu.Unlock()

	preview, err := ImportLegacy(raw, now())
	if err != nil {
		return Preview{}, err
	}

	m.mu.Lock()
	m.sessions[preview.PreviewID] = &Session{Preview: preview}
	m.mu.Unlock()
	return preview, nil
}

// Select 更新勾选集合，并返回重新计算的空间收益与离线影响。
func (m *Manager) Select(previewID string, selection []string) (Preview, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	session, ok := m.sessions[previewID]
	if !ok {
		return Preview{}, ErrUnknownPreview
	}
	if session.Preview.Status == PreviewStale {
		return Preview{}, ErrStale
	}
	session.Preview = ApplySelection(session.Preview, selection)
	return session.Preview, nil
}

// MarkStale 将页面已离开的预览会话标记为 stale。
func (m *Manager) MarkStale(previewID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	session, ok := m.sessions[previewID]
	if !ok {
		return ErrUnknownPreview
	}
	session.Preview.Status = PreviewStale
	return nil
}

// Get 返回预览会话；stale 会话拒绝后续读取。
func (m *Manager) Get(previewID string) (*Session, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	session, ok := m.sessions[previewID]
	if !ok {
		return nil, ErrUnknownPreview
	}
	if session.Preview.Status == PreviewStale {
		return nil, ErrStale
	}
	return session, nil
}

// Execute 执行勾选清理。失败时 ExecuteCleanup 已恢复索引，
// 管理器只保存并返回 rolled_back 报告。
func (m *Manager) Execute(previewID string) (*ExecutionReport, error) {
	m.mu.Lock()
	session, ok := m.sessions[previewID]
	if !ok {
		m.mu.Unlock()
		return nil, ErrUnknownPreview
	}
	if session.Preview.Status == PreviewStale {
		m.mu.Unlock()
		return nil, ErrStale
	}
	preview := session.Preview
	m.mu.Unlock()

	report := ExecuteCleanup(m.store, preview)

	m.mu.Lock()
	defer m.mu.Unlock()
	if current, ok := m.sessions[previewID]; ok {
		current.Report = report
		current.Preview.Status = report.Status
	}
	return report, nil
}
