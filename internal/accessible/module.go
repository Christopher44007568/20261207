// Package accessible 实现“可访问环节模块”：为前端可访问拖拽排序
// 演示生成边界数据，并支持在多个预设场景之间切换。
package accessible

import (
	"errors"
	"fmt"
	"sort"
	"sync"
)

// Item 是排序列表中的一个条目，ID 为跨鼠标/触摸/键盘操作共用的稳定身份。
type Item struct {
	ID       string `json:"id"`
	GroupID  string `json:"groupId"`
	Label    string `json:"label"`
	Type     string `json:"type"`
	Assignee string `json:"assignee,omitempty"`
	Estimate int    `json:"estimate,omitempty"`
	Order    int    `json:"order"`
}

// Group 是一个分组，Accepts 声明允许放置的条目类型（合法放置位置）。
type Group struct {
	ID      string   `json:"id"`
	Title   string   `json:"title"`
	Accepts []string `json:"accepts"`
}

// Snapshot 是模块向客户端提供的一次性数据快照。
type Snapshot struct {
	Scenario string  `json:"scenario"`
	Groups   []Group `json:"groups"`
	Items    []Item  `json:"items"`
}

// Module 持有当前场景并可生成边界数据。并发安全。
type Module struct {
	mu       sync.RWMutex
	scenario string
}

// NewModule 返回默认场景（standard）的模块。
func NewModule() *Module {
	return &Module{scenario: ScenarioStandard}
}

// ErrUnknownScenario 在请求不存在的场景时返回。
var ErrUnknownScenario = errors.New("accessible: unknown scenario")

// Scenarios 返回全部可用场景名（按字典序，保证输出稳定）。
func Scenarios() []string {
	names := make([]string, 0, len(scenarioBuilders))
	for name := range scenarioBuilders {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

// Scenario 返回当前场景名。
func (m *Module) Scenario() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.scenario
}

// Switch 切换场景；场景不存在时返回 ErrUnknownScenario 且保持原场景。
func (m *Module) Switch(name string) error {
	if _, ok := scenarioBuilders[name]; !ok {
		return fmt.Errorf("%w: %q", ErrUnknownScenario, name)
	}
	m.mu.Lock()
	m.scenario = name
	m.mu.Unlock()
	return nil
}

// Boundary 生成当前场景下的边界数据快照。
func (m *Module) Boundary() Snapshot {
	m.mu.RLock()
	name := m.scenario
	m.mu.RUnlock()
	groups, items := scenarioBuilders[name]()
	return Snapshot{Scenario: name, Groups: groups, Items: items}
}
