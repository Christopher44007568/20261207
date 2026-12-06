// Package stage models the "fluid type" processing stage. It records
// conflict evidence when a source object has been removed and the stage
// is modified through different entry points, and refuses to rewrite
// requests whose stage has already ended.
package stage

import (
	"errors"
	"time"
)

// Status is the lifecycle state of a stage record.
type Status string

const (
	StatusOpen    Status = "open"
	StatusWriting Status = "writing"
	StatusEnded   Status = "ended" // terminal: no further state writes
)

// IsTerminal reports whether the status rejects state rewrites.
func (s Status) IsTerminal() bool { return s == StatusEnded }

// Entry is the entry point through which a modification arrives.
type Entry string

const (
	EntryPanel  Entry = "panel"
	EntryAPI    Entry = "api"
	EntryImport Entry = "import"
)

// Reason codes for conflict evidence.
const (
	ReasonSourceRemovedSameEntry  = "SOURCE_REMOVED_SAME_ENTRY"
	ReasonSourceRemovedCrossEntry = "SOURCE_REMOVED_CROSS_ENTRY"
)

var (
	// ErrStageEnded blocks any state write to an ended record.
	ErrStageEnded = errors.New("stage: record has ended and cannot be rewritten")
	// ErrRecordNotFound is returned for unknown record ids.
	ErrRecordNotFound = errors.New("stage: record not found")
)

// Source tracks the origin object of a stage record.
type Source struct {
	ID      string `json:"id"`
	Removed bool   `json:"removed"`
}

// Record is one fluid-type stage request.
type Record struct {
	ID         string         `json:"id"`
	StageID    string         `json:"stageId"`
	Status     Status         `json:"status"`
	Source     Source         `json:"source"`
	LastEntry  Entry          `json:"lastEntry"`
	Payload    map[string]any `json:"payload,omitempty"`
	UpdatedAt  time.Time      `json:"updatedAt"`
	Conflicted bool           `json:"conflicted"`
}

// ConflictEvidence captures why a modification was treated as a conflict.
type ConflictEvidence struct {
	ID            string         `json:"id"`
	RecordID      string         `json:"recordId"`
	StageID       string         `json:"stageId"`
	Reason        string         `json:"reason"`
	Entry         Entry          `json:"entry"`
	PreviousEntry Entry          `json:"previousEntry"`
	SourceRemoved bool           `json:"sourceRemoved"`
	PriorSnapshot *Record        `json:"priorSnapshot"`
	Payload       map[string]any `json:"payload,omitempty"`
	RecordedAt    time.Time      `json:"recordedAt"`
}
