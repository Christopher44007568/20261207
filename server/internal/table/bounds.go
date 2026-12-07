package table

import (
	"fmt"
	"strings"
)

// MaxWindowSize is the hard upper bound on rows returned in one response.
const MaxWindowSize = 100

const defaultWindowSize = 50

// ClampWindow turns untrusted paging input into a valid inclusive 1-based
// span. Negative or zero values fall back to the defaults; over-large limits
// are capped at MaxWindowSize instead of being rejected, keeping every
// response boundary-controlled.
func ClampWindow(start, limit, total int) (int, int) {
	if total <= 0 {
		return 0, 0
	}
	if start < 1 {
		start = 1
	}
	if start > total {
		start = total
	}
	if limit < 1 {
		limit = defaultWindowSize
	}
	if limit > MaxWindowSize {
		limit = MaxWindowSize
	}
	end := start + limit - 1
	if end > total {
		end = total
	}
	return start, end
}

// BuildWindow materializes the bounded row slice for a snapshot.
func BuildWindow(snap Snapshot, start, end int) Window {
	total := len(snap.Order)
	start, end = ClampWindow(start, end-start+1, total)
	if start == 0 {
		return Window{Revision: snap.Revision, TotalRows: total, Columns: snap.Columns, Rows: []Row{}}
	}
	rows := make([]Row, 0, end-start+1)
	for pos := start; pos <= end; pos++ {
		id := snap.Order[pos-1]
		rows = append(rows, Row{
			ID:    id,
			Index: pos,
			Cells: snap.Records[id-1],
		})
	}
	return Window{
		Revision:  snap.Revision,
		TotalRows: total,
		Start:     start,
		End:       end,
		Rows:      rows,
		Columns:   snap.Columns,
	}
}

func clampPosition(value, total int) int {
	if total == 0 {
		return 0
	}
	if value < 1 {
		return 1
	}
	if value > total {
		return total
	}
	return value
}

func (snap Snapshot) columnExists(key string) bool {
	for _, col := range snap.Columns {
		if col.Key == key {
			return true
		}
	}
	return false
}

// selectionSpan maps selected stable ids onto their current sorted positions
// and returns the inclusive span plus the selected count.
func (snap Snapshot) selectionSpan() (Range, int) {
	count := len(snap.Selected)
	if count == 0 {
		return Range{Start: 0, End: 0}, 0
	}
	position := make(map[int]int, len(snap.Order))
	for pos, id := range snap.Order {
		position[id] = pos + 1
	}
	minPos, maxPos := 0, 0
	for id := range snap.Selected {
		pos, ok := position[id]
		if !ok {
			continue
		}
		if minPos == 0 || pos < minPos {
			minPos = pos
		}
		if pos > maxPos {
			maxPos = pos
		}
	}
	return Range{Start: minPos, End: maxPos}, count
}

// BuildSummary assembles the concise screen-reader summary for one snapshot.
// Row/column identities are stable even when virtual scrolling recycles DOM
// nodes, because they come from data position rather than element instances.
func BuildSummary(snap Snapshot, currentRow int, currentCol string, viewStart, viewEnd int) Summary {
	total := len(snap.Order)
	rowPos := clampPosition(currentRow, total)
	if !snap.columnExists(currentCol) {
		if len(snap.Columns) > 0 {
			currentCol = snap.Columns[0].Key
		}
	}

	current := Current{Row: rowPos, Column: currentCol}
	if rowPos > 0 {
		id := snap.Order[rowPos-1]
		record := snap.Records[id-1]
		current.Value = record[currentCol]
		current.Display = fmt.Sprintf("第 %d 行，%s：%s",
			rowPos, snap.columnName(currentCol), current.Value)
	}

	selection, selectedCount := snap.selectionSpan()
	viewStart, viewEnd = ClampWindow(viewStart, viewEnd-viewStart+1, total)

	summary := Summary{
		Revision:      snap.Revision,
		TotalRows:     total,
		TotalColumns:  len(snap.Columns),
		Current:       current,
		Sort:          snap.Sort,
		Selection:     selection,
		SelectedCount: selectedCount,
		ViewStart:     viewStart,
		ViewEnd:       viewEnd,
	}
	summary.Announcement = ComposeAnnouncement(summary, snap)
	return summary
}

func (snap Snapshot) columnName(key string) string {
	for _, col := range snap.Columns {
		if col.Key == key {
			return col.Name
		}
	}
	return key
}

// ComposeAnnouncement renders the one-line spoken form of a summary. Keeping
// composition on the service guarantees every client speaks the same
// boundary-controlled wording.
func ComposeAnnouncement(s Summary, snap Snapshot) string {
	var b strings.Builder
	b.WriteString(s.Current.Display)
	if len(s.Sort) > 0 {
		parts := make([]string, 0, len(s.Sort))
		for _, rule := range s.Sort {
			direction := "升序"
			if rule.Order == "desc" {
				direction = "降序"
			}
			parts = append(parts, snap.columnName(rule.Column)+direction)
		}
		b.WriteString("；排序：")
		b.WriteString(strings.Join(parts, "，"))
	}
	if s.SelectedCount > 0 {
		if s.Selection.Start == s.Selection.End {
			b.WriteString(fmt.Sprintf("；已选择第 %d 行，共 %d 行",
				s.Selection.Start, s.SelectedCount))
		} else {
			b.WriteString(fmt.Sprintf("；已选择第 %d 到 %d 行，共 %d 行",
				s.Selection.Start, s.Selection.End, s.SelectedCount))
		}
	}
	b.WriteString(fmt.Sprintf("；共 %d 行 %d 列", s.TotalRows, s.TotalColumns))
	return b.String()
}
