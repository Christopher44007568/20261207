package table

import (
	"sort"
	"strconv"
)

// sortStable reorders stable row ids (1-based) according to the sort rules.
// Unknown columns and unknown orders are ignored so callers can never make
// the service panic on untrusted input.
func sortStable(order []int, records []map[string]string, rules []Sort) {
	if len(rules) == 0 {
		return
	}
	valid := make(map[string]bool)
	for _, col := range columnKeys(records) {
		valid[col] = true
	}
	sort.SliceStable(order, func(a, b int) bool {
		left := records[order[a]-1]
		right := records[order[b]-1]
		for _, rule := range rules {
			if !valid[rule.Column] || (rule.Order != "asc" && rule.Order != "desc") {
				continue
			}
			lv, rv := left[rule.Column], right[rule.Column]
			if lv == rv {
				continue
			}
			less := compareValues(lv, rv)
			if rule.Order == "desc" {
				less = !less
			}
			return less
		}
		return false
	})
}

func columnKeys(records []map[string]string) []string {
	if len(records) == 0 {
		return nil
	}
	keys := make([]string, 0, len(records[0]))
	for key := range records[0] {
		keys = append(keys, key)
	}
	return keys
}

// compareValues compares numerically when both sides are integers, otherwise
// lexicographically.
func compareValues(left, right string) bool {
	ln, lerr := strconv.Atoi(left)
	rn, rerr := strconv.Atoi(right)
	if lerr == nil && rerr == nil {
		return ln < rn
	}
	return left < right
}
