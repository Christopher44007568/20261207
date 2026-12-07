// Package version implements schema version comparison for the slot event
// bubble debugger's local data service.
package version

import (
	"fmt"
	"strconv"
	"strings"
)

// Current is the schema version produced by the current debugger.
const Current = 2

// Legacy is the oldest schema version accepted by the import/rerun gate.
const Legacy = 1

// Supported lists every schema version the service can read.
var Supported = []int{Legacy, Current}

// Compare compares two dotted numeric version strings. It returns -1 when
// a < b, 0 when they are equal and 1 when a > b. Non-numeric suffixes are
// ignored, so "2" and "v2.0" compare equal.
func Compare(a, b string) int {
	pa := parseParts(a)
	pb := parseParts(b)
	n := len(pa)
	if len(pb) > n {
		n = len(pb)
	}
	for i := 0; i < n; i++ {
		x, y := 0, 0
		if i < len(pa) {
			x = pa[i]
		}
		if i < len(pb) {
			y = pb[i]
		}
		if x < y {
			return -1
		}
		if x > y {
			return 1
		}
	}
	return 0
}

func parseParts(s string) []int {
	s = strings.TrimSpace(s)
	s = strings.TrimPrefix(s, "v")
	s = strings.TrimPrefix(s, "V")
	parts := strings.Split(s, ".")
	out := make([]int, 0, len(parts))
	for _, part := range parts {
		n := 0
		for _, r := range part {
			if r < '0' || r > '9' {
				break
			}
			n = n*10 + int(r-'0')
		}
		out = append(out, n)
	}
	return out
}

// Report describes the version relationship between imported/old data and
// the current schema. It is returned by every import and rerun-prepare call
// so the UI can show the comparison and gate the rerun on it.
type Report struct {
	From       int    `json:"from"`
	To         int    `json:"to"`
	FromLabel  string `json:"fromLabel"`
	ToLabel    string `json:"toLabel"`
	Relation   string `json:"relation"` // older | same | newer | unknown
	Comparable bool   `json:"comparable"`
	Compatible bool   `json:"compatible"`
	Migratable bool   `json:"migratable"`
	Migrated   bool   `json:"migrated"`
	Supported  bool   `json:"supported"`
	Message    string `json:"message"`
}

// Check builds a comparison report for numeric schema versions.
func Check(from, to int, migrated bool) Report {
	r := Report{From: from, To: to, FromLabel: strconv.Itoa(from), ToLabel: strconv.Itoa(to)}
	r.Comparable = from > 0 && to > 0
	switch {
	case from == to:
		r.Relation = "same"
	case from < to:
		r.Relation = "older"
	case from > to:
		r.Relation = "newer"
	}
	r.Supported = isSupported(from)
	r.Migratable = r.Relation == "older" && r.Supported
	r.Migrated = migrated && r.Migratable
	r.Compatible = r.Relation == "same" || r.Migratable
	switch {
	case r.Relation == "same":
		r.Message = fmt.Sprintf("数据版本 v%d 与当前版本 v%d 一致，可直接重跑。", from, to)
	case r.Migrated:
		r.Message = fmt.Sprintf("旧数据 v%d 已迁移到当前 v%d；重跑前已核对版本并分配新任务号。", from, to)
	case r.Migratable:
		r.Message = fmt.Sprintf("检测到旧版本 v%d（当前 v%d），导入时将自动迁移。", from, to)
	case r.Relation == "newer":
		r.Message = fmt.Sprintf("数据版本 v%d 新于服务支持的 v%d，请升级数据服务后再重跑。", from, to)
	default:
		r.Message = "无法识别的数据版本，已阻止重跑。"
	}
	return r
}

// CheckString parses string versions and builds a report.
func CheckString(from, to string) (Report, error) {
	f, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(from, "v")))
	if err != nil || f <= 0 {
		return Report{}, fmt.Errorf("invalid version %q", from)
	}
	t, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(to, "v")))
	if err != nil || t <= 0 {
		return Report{}, fmt.Errorf("invalid version %q", to)
	}
	return Check(f, t, false), nil
}

func isSupported(v int) bool {
	for _, s := range Supported {
		if s == v {
			return true
		}
	}
	return false
}
