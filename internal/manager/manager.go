// Package manager implements the slot fallback content manager: it validates
// simulated entries, keeps one confirmed decision per named slot, parks
// duplicated names in a to-repair queue and moves late/replayed results into
// history while reusing the final confirmation.
package manager

import (
	"sync"
)

// Statuses recorded for every processed entry.
const (
	StatusApplied  = "applied"
	StatusRemoved  = "removed"
	StatusSkipped  = "skipped"
	StatusToRepair = "to_repair"
	StatusReplayed = "replayed"
)

// Reasons attached to skipped / to-repair / replayed records.
const (
	ReasonEmptyContent  = "empty_content"
	ReasonMissingSlot   = "missing_named_slot"
	ReasonDuplicateName = "duplicate_slot_name"
	ReasonLateResult    = "late_result_kept_final"
	ReasonReplayKept    = "replay_kept_final"
	ReasonNoOriginal    = "replay_original_unknown"
)

// Decision is the final confirmation for a slot name.
type Decision struct {
	SlotName string `json:"slot_name"`
	EntryID  string `json:"entry_id"`
	Kind     string `json:"kind"`
	Content  string `json:"content,omitempty"`
	Layer    int    `json:"layer"`
	Version  int    `json:"version"`
	At       int64  `json:"at"`
}

// HistoryItem records how one entry was handled. Skipped items keep their
// reason and source so both synchronized views can explain them.
type HistoryItem struct {
	EntryID   string `json:"entry_id"`
	SlotName  string `json:"slot_name"`
	Kind      string `json:"kind"`
	Source    string `json:"source"`
	Status    string `json:"status"`
	Reason    string `json:"reason,omitempty"`
	At        int64  `json:"at"`
	LatestAt  int64  `json:"latest_at"`
	TimesSeen int    `json:"times_seen"`
}

// RepairItem is a duplicated name waiting for manual repair.
type RepairItem struct {
	EntryID  string `json:"entry_id"`
	SlotName string `json:"slot_name"`
	Reason   string `json:"reason"`
	Source   string `json:"source"`
	At       int64  `json:"at"`
	Content  string `json:"content,omitempty"`
}

// View is one synchronized projection of the manager state.
type View struct {
	Name     string              `json:"name"`
	Active   map[string]Decision `json:"active"`
	History  []HistoryItem       `json:"history"`
	ToRepair []RepairItem        `json:"to_repair"`
	Skipped  []HistoryItem       `json:"skipped"`
	Revision int                 `json:"revision"`
}

// Snapshot is returned by the API and consumed by both frontend views.
type Snapshot struct {
	DeclaredSlots []string            `json:"declared_slots"`
	Active        map[string]Decision `json:"active"`
	History       []HistoryItem       `json:"history"`
	ToRepair      []RepairItem        `json:"to_repair"`
	Skipped       []HistoryItem       `json:"skipped"`
	Views         []View              `json:"views"`
	Revision      int                 `json:"revision"`
}

// Manager is safe for concurrent use.
type Manager struct {
	mu sync.Mutex

	declared map[string]bool

	active      map[string]Decision // slot name -> current decision
	historyByID map[string]int      // entry id -> index in history
	history     []HistoryItem
	repair      []RepairItem
	skipped     []HistoryItem

	seenIDs  map[string]bool
	revision int
}

// New creates a manager for the declared slot names. A missing named slot in
// an entry never blocks rendering; it is recorded as a skipped record instead.
func New(declaredSlots []string) *Manager {
	declared := make(map[string]bool, len(declaredSlots))
	for _, name := range declaredSlots {
		declared[name] = true
	}
	return &Manager{
		declared:    declared,
		active:      map[string]Decision{},
		historyByID: map[string]int{},
		seenIDs:     map[string]bool{},
	}
}
