package diff

import "strings"

// Op identifies the kind of a diff row.
type Op string

const (
	OpEqual Op = "equal"
	OpAdd   Op = "add"
	OpDel   Op = "del"
)

// Row is one aligned row in the two-pane diff view. Exactly one of the
// panes is populated for add/del rows; equal rows populate both.
type Row struct {
	ID     string `json:"id"`
	Op     Op     `json:"op"`
	Left   *Line  `json:"left,omitempty"`
	Right  *Line  `json:"right,omitempty"`
	HunkID string `json:"hunkId"`
	// Visible is only false when a filter hides the row; keyboard
	// navigation must never land on an invisible row.
	Visible bool `json:"visible"`
}

// Line is a single rendered text line.
type Line struct {
	LineNo int    `json:"lineNo"`
	Text   string `json:"text"`
}

// Hunk groups consecutive changed rows and carries reconciliation metadata
// (origin source, handled state).
type Hunk struct {
	ID       string `json:"id"`
	Source   Source `json:"source"`
	Handled  bool   `json:"handled"`
	RowStart int    `json:"rowStart"`
	RowEnd   int    `json:"rowEnd"`
	AddCount int    `json:"addCount"`
	DelCount int    `json:"delCount"`
}

// Source records where a hunk came from, so the diff list can be tied back
// to the importing session / file for front/back reconciliation.
type Source struct {
	ImportID string `json:"importId"`
	Session  string `json:"session"`
	File     string `json:"file"`
	LeftRev  string `json:"leftRev"`
	RightRev string `json:"rightRev"`
}

// splitLines splits text into lines without a trailing empty line for the
// final newline, mirroring common diff tool behaviour.
func splitLines(text string) []string {
	if text == "" {
		return nil
	}
	lines := strings.Split(text, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	return lines
}

// Compute builds aligned rows from left/right text using an LCS table.
func Compute(leftText, rightText string) []Row {
	left := splitLines(leftText)
	right := splitLines(rightText)
	n, m := len(left), len(right)

	lcs := make([][]int, n+1)
	for i := range lcs {
		lcs[i] = make([]int, m+1)
	}
	for i := n - 1; i >= 0; i-- {
		for j := m - 1; j >= 0; j-- {
			if left[i] == right[j] {
				lcs[i][j] = lcs[i+1][j+1] + 1
			} else if lcs[i+1][j] >= lcs[i][j+1] {
				lcs[i][j] = lcs[i+1][j]
			} else {
				lcs[i][j] = lcs[i][j+1]
			}
		}
	}

	rows := make([]Row, 0, n+m)
	i, j := 0, 0
	leftNo, rightNo := 1, 1
	rowIdx := 0
	for i < n || j < m {
		if i < n && j < m && left[i] == right[j] {
			rows = append(rows, Row{
				ID:      rowID(rowIdx),
				Op:      OpEqual,
				Left:    &Line{LineNo: leftNo, Text: left[i]},
				Right:   &Line{LineNo: rightNo, Text: right[j]},
				Visible: true,
			})
			i, j, leftNo, rightNo = i+1, j+1, leftNo+1, rightNo+1
		} else if j < m && (i >= n || lcs[i][j+1] > lcs[i+1][j]) {
			rows = append(rows, Row{
				ID:      rowID(rowIdx),
				Op:      OpAdd,
				Right:   &Line{LineNo: rightNo, Text: right[j]},
				Visible: true,
			})
			j, rightNo = j+1, rightNo+1
		} else {
			rows = append(rows, Row{
				ID:      rowID(rowIdx),
				Op:      OpDel,
				Left:    &Line{LineNo: leftNo, Text: left[i]},
				Visible: true,
			})
			i, leftNo = i+1, leftNo+1
		}
		rowIdx++
	}
	return rows
}

func rowID(index int) string {
	return "r" + itoa(index)
}

func itoa(v int) string {
	if v == 0 {
		return "0"
	}
	var buf [20]byte
	pos := len(buf)
	neg := v < 0
	if neg {
		v = -v
	}
	for v > 0 {
		pos--
		buf[pos] = byte('0' + v%10)
		v /= 10
	}
	if neg {
		pos--
		buf[pos] = '-'
	}
	return string(buf[pos:])
}
