package server

import (
	"errors"
	"fmt"
	"sort"
	"strings"
)

// Slot is a named region in the page layout. Slots may be nested.
// Name is the accessible name and must be unique across the whole tree.
type Slot struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	Content  string  `json:"content,omitempty"`
	Children []*Slot `json:"children,omitempty"`
}

// UnassignedItem holds content of a deleted slot until the user re-assigns it.
type UnassignedItem struct {
	SlotID   string `json:"slotId"`
	SlotName string `json:"slotName"`
	Content  string `json:"content"`
}

// Layout is the persisted page layout document.
type Layout struct {
	Version    int64            `json:"version"`
	Slots      []*Slot          `json:"slots"`
	Unassigned []UnassignedItem `json:"unassigned,omitempty"`
}

// ValidationError reports a client-correctable layout problem (HTTP 422).
type ValidationError struct{ Problems []string }

func (e *ValidationError) Error() string {
	return "layout validation failed: " + strings.Join(e.Problems, "; ")
}

// ConflictError reports a stale-writer conflict (HTTP 409).
type ConflictError struct {
	Expected int64
	Actual   int64
}

func (e *ConflictError) Error() string {
	return fmt.Sprintf("layout version conflict: client based on %d, current is %d", e.Expected, e.Actual)
}

var ErrEmptyName = errors.New("slot name must not be empty")

// ValidateLayout enforces the invariants that block saving:
// non-empty names and globally unique names (including nested slots).
func ValidateLayout(l *Layout) error {
	var problems []string
	seen := map[string]int{}
	var walk func(slots []*Slot, path string)
	walk = func(slots []*Slot, path string) {
		for _, s := range slots {
			if s == nil {
				problems = append(problems, path+": null slot")
				continue
			}
			here := path + "/" + s.Name
			name := strings.TrimSpace(s.Name)
			if name == "" {
				problems = append(problems, fmt.Sprintf("slot %q has an empty name", s.ID))
			} else {
				seen[name]++
				if seen[name] == 2 {
					problems = append(problems, fmt.Sprintf("duplicate slot name %q", name))
				}
			}
			walk(s.Children, here)
		}
	}
	walk(l.Slots, "")
	if len(problems) > 0 {
		sort.Strings(problems)
		return &ValidationError{Problems: problems}
	}
	return nil
}

// Flatten returns slots in deterministic pre-order (depth-first), which is the
// order the orchestrator processes nested slots.
func Flatten(slots []*Slot) []*Slot {
	var out []*Slot
	var walk func(ss []*Slot)
	walk = func(ss []*Slot) {
		for _, s := range ss {
			if s == nil {
				continue
			}
			out = append(out, s)
			walk(s.Children)
		}
	}
	walk(slots)
	return out
}
