package mockapi

import (
	"fmt"
	"sort"
	"sync"
	"time"
)

// Store is an in-memory, concurrency-safe data source for the sample API.
// It exists solely for local end-to-end debugging of the touch layer.
type Store struct {
	mu    sync.RWMutex
	items map[string]FeedItem
	now   func() time.Time
}

func NewStore() *Store {
	s := &Store{
		items: make(map[string]FeedItem),
		now:   time.Now,
	}
	s.seed()
	return s
}

func (s *Store) seed() {
	titles := []string{
		"嵌套滚动协商", "长按上下文动作", "拖拽排序", "滑动切换",
		"取消不触发点击", "键盘等价路径", "迟到结果归属核对", "失败态可重试",
		"页面隐藏释放捕获", "边界后父级接管",
	}
	for i, title := range titles {
		id := fmt.Sprintf("item-%02d", i+1)
		s.items[id] = FeedItem{
			ID:        id,
			Title:     title,
			Detail:    fmt.Sprintf("模拟数据 %d：由 Go 样例接口生成，可直接渲染。", i+1),
			Owner:     "child",
			Order:     i,
			UpdatedAt: s.now().UTC().Format(time.RFC3339),
		}
	}
}

func (s *Store) List() []FeedItem {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]FeedItem, 0, len(s.items))
	for _, item := range s.items {
		out = append(out, item)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Order < out[j].Order })
	return out
}

func (s *Store) Get(id string) (FeedItem, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	item, ok := s.items[id]
	return item, ok
}

// Mark simulates a long-press action: it updates the item's timestamp and
// owner echo, then returns the fresh copy.
func (s *Store) Mark(id, owner string) (FeedItem, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	item, ok := s.items[id]
	if !ok {
		return FeedItem{}, false
	}
	item.UpdatedAt = s.now().UTC().Format(time.RFC3339)
	item.Owner = owner
	s.items[id] = item
	return item, true
}

// Reorder moves an item to a new order position and renumbers siblings.
func (s *Store) Reorder(id string, toOrder int) (FeedItem, int, int, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	target, ok := s.items[id]
	if !ok {
		return FeedItem{}, 0, 0, false
	}
	from := target.Order
	for otherID, other := range s.items {
		if otherID == id {
			continue
		}
		switch {
		case from < toOrder && other.Order > from && other.Order <= toOrder:
			other.Order--
		case from > toOrder && other.Order < from && other.Order >= toOrder:
			other.Order++
		}
		s.items[otherID] = other
	}
	target.Order = toOrder
	s.items[id] = target
	return target, from, toOrder, true
}

// SnapshotLen helps tests verify seed state.
func (s *Store) SnapshotLen() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.items)
}
