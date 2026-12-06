package timeline

import (
	"sort"
	"sync"
	"time"
)

// Store 是线程安全的事件存储，revision 在每次写回后递增。
type Store struct {
	mu       sync.RWMutex
	events   map[string]Event
	revision int64
}

func NewStore(seed []Event) *Store {
	s := &Store{events: make(map[string]Event, len(seed)), revision: 1}
	for _, ev := range seed {
		s.events[ev.ID] = ev
	}
	return s
}

func (s *Store) Revision() int64 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.revision
}

// Upsert 按稳定 ID 写入或更新事件，并递增 revision。
func (s *Store) Upsert(ev Event) Event {
	s.mu.Lock()
	defer s.mu.Unlock()
	if ev.UpdatedAt.IsZero() {
		ev.UpdatedAt = time.Now()
	}
	s.events[ev.ID] = ev
	s.revision++
	return ev
}

func (s *Store) Get(id string) (Event, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ev, ok := s.events[id]
	return ev, ok
}

func contains(list []string, v string) bool {
	for _, item := range list {
		if item == v {
			return true
		}
	}
	return false
}

// Snapshot 返回按 (StartAt, ID) 稳定排序后的全部事件副本。
func (s *Store) Snapshot() []Event {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Event, 0, len(s.events))
	for _, ev := range s.events {
		out = append(out, ev)
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].StartAt.Equal(out[j].StartAt) {
			return out[i].StartAt.Before(out[j].StartAt)
		}
		return out[i].ID < out[j].ID
	})
	return out
}

func matchFilter(ev Event, q Query) bool {
	if len(q.Kinds) > 0 && !contains(q.Kinds, ev.Kind) {
		return false
	}
	if len(q.Statuses) > 0 && !contains(q.Statuses, ev.Status) {
		return false
	}
	if q.Owner != "" && ev.Owner != q.Owner {
		return false
	}
	return true
}

func clippedSide(ev Event, start, end time.Time) (bool, string) {
	left := ev.StartAt.Before(start)
	right := ev.EndAt.After(end)
	switch {
	case left && right:
		return true, "both"
	case left:
		return true, "left"
	case right:
		return true, "right"
	default:
		return false, ""
	}
}

// Query 视口：返回与窗口相交、且通过筛选的事件。
func (s *Store) Viewport(q Query, def Window) ViewportResponse {
	start := time.UnixMilli(q.WindowStart)
	end := time.UnixMilli(q.WindowEnd)
	if !end.After(start) {
		start, end = def.Start, def.End
	}
	all := s.Snapshot()
	resp := ViewportResponse{
		WindowStart:   start.UnixMilli(),
		WindowEnd:     end.UnixMilli(),
		DefaultStart:  def.Start.UnixMilli(),
		DefaultEnd:    def.End.UnixMilli(),
		VisibleEvents: []VisibleEvent{},
		OrderedIDs:    []string{},
		Revision:      s.Revision(),
	}
	for _, ev := range all {
		if !matchFilter(ev, q) {
			continue
		}
		resp.TotalMatched++
		if !ev.EndAt.After(start) || !ev.StartAt.Before(end) {
			continue // 与半开窗口 [start,end) 不相交
		}
		clipped, side := clippedSide(ev, start, end)
		resp.VisibleEvents = append(resp.VisibleEvents, VisibleEvent{
			ID:          ev.ID,
			Title:       ev.Title,
			Owner:       ev.Owner,
			Kind:        ev.Kind,
			Status:      ev.Status,
			StartAt:     ev.StartAt.UnixMilli(),
			EndAt:       ev.EndAt.UnixMilli(),
			UpdatedAt:   ev.UpdatedAt.UnixMilli(),
			Clipped:     clipped,
			ClippedSide: side,
		})
		resp.OrderedIDs = append(resp.OrderedIDs, ev.ID)
	}
	return resp
}
