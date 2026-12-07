// Package table holds the in-memory dataset and the bounded snapshot types
// served to the screen-reader table-summary endpoint.
package table

import (
	"fmt"
	"sync"
	"time"
)

// Sort describes one active sort rule.
type Sort struct {
	Column string `json:"column"`
	Order  string `json:"order"` // "asc" | "desc"
}

// Range is an inclusive 1-based row span inside the current sort order.
type Range struct {
	Start int `json:"start"`
	End   int `json:"end"`
}

// Current identifies the focused cell by stable row/column identity.
type Current struct {
	Row     int    `json:"row"`
	Column  string `json:"column"`
	Display string `json:"display"`
	Value   string `json:"value"`
}

// Column is the ordered column schema of the table.
type Column struct {
	Key  string `json:"key"`
	Name string `json:"name"`
}

// Row is one data record keyed by stable row identity.
type Row struct {
	ID    int               `json:"id"`
	Index int               `json:"index"` // 1-based position in the current sort order
	Cells map[string]string `json:"cells"`
}

// Summary is the concise, boundary-controlled payload for screen readers.
type Summary struct {
	Revision      int     `json:"revision"`
	TotalRows     int     `json:"totalRows"`
	TotalColumns  int     `json:"totalColumns"`
	Current       Current `json:"current"`
	Sort          []Sort  `json:"sort"`
	Selection     Range   `json:"selection"`
	SelectedCount int     `json:"selectedCount"`
	ViewStart     int     `json:"viewStart"`
	ViewEnd       int     `json:"viewEnd"`
	Announcement  string  `json:"announcement"`
	ServerTime    string  `json:"serverTime"`
}

// Window is a bounded slice of rows plus the revision it was read at.
type Window struct {
	Revision  int      `json:"revision"`
	TotalRows int      `json:"totalRows"`
	Start     int      `json:"start"`
	End       int      `json:"end"`
	Rows      []Row    `json:"rows"`
	Columns   []Column `json:"columns"`
}

// Store is a concurrency-safe, sortable, selectable in-memory table.
type Store struct {
	mu       sync.RWMutex
	columns  []Column
	records  []map[string]string
	sort     []Sort
	selected map[int]struct{}
	revision int
}

// New builds a deterministic dataset of rowCount rows for testing and demos.
func New(rowCount int) *Store {
	columns := []Column{
		{Key: "id", Name: "编号"},
		{Key: "name", Name: "名称"},
		{Key: "region", Name: "区域"},
		{Key: "amount", Name: "金额"},
		{Key: "updated", Name: "更新时间"},
	}
	regions := []string{"华东", "华南", "华北", "西南", "海外"}
	records := make([]map[string]string, rowCount)
	for i := 0; i < rowCount; i++ {
		records[i] = map[string]string{
			"id":     fmt.Sprintf("%d", i+1),
			"name":   fmt.Sprintf("记录 %d", i+1),
			"region": regions[i%len(regions)],
			"amount": fmt.Sprintf("%d", (i*137)%9000+100),
			"updated": time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).
				AddDate(0, 0, i).Format("2006-01-02"),
		}
	}
	return &Store{
		columns:  columns,
		selected: map[int]struct{}{},
		records:  records,
		revision: 1,
	}
}

// Revision returns the current monotonic data version.
func (s *Store) Revision() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.revision
}

func (s *Store) bump() {
	s.revision++
}

// SetSort replaces the active sort rules and bumps the revision.
func (s *Store) SetSort(rules []Sort) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sort = append([]Sort(nil), rules...)
	s.bump()
}

// SetSelection replaces the selected stable row id set and bumps the revision.
func (s *Store) SetSelection(ids []int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := make(map[int]struct{}, len(ids))
	for _, id := range ids {
		next[id] = struct{}{}
	}
	s.selected = next
	s.bump()
}

// Snapshot is an immutable point-in-time view used to build responses.
type Snapshot struct {
	Revision int
	Columns  []Column
	Order    []int // stable row ids in current sort order
	Records  []map[string]string
	Selected map[int]struct{}
	Sort     []Sort
}

// Snapshot takes a consistent read so concurrent edits cannot interleave
// inside a single response build.
func (s *Store) Snapshot() Snapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()

	order := make([]int, len(s.records))
	for i := range s.records {
		order[i] = i + 1
	}
	sortStable(order, s.records, s.sort)

	selected := make(map[int]struct{}, len(s.selected))
	for id := range s.selected {
		selected[id] = struct{}{}
	}
	return Snapshot{
		Revision: s.revision,
		Columns:  append([]Column(nil), s.columns...),
		Order:    order,
		Records:  s.records,
		Selected: selected,
		Sort:     append([]Sort(nil), s.sort...),
	}
}

// RowCount reports the dataset size without taking a full snapshot.
func (s *Store) RowCount() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.records)
}
