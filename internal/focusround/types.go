// Package focusround implements the mock "focus wheel round" service:
// delayed per-operation responses, deterministic fault injection with
// reasons, an append-only operation ledger that stamps source version and
// error point, and the recovery state machine.
package focusround

import "focusoutline/internal/theme"

// Target is one real focusable control in the shared catalog.
type Target struct {
	ID         string   `json:"id"`
	Section    string   `json:"section"`
	Kind       string   `json:"kind"`
	Label      string   `json:"label"`
	Tag        string   `json:"tag"`
	Role       string   `json:"role,omitempty"`
	TestID     string   `json:"testid"`
	Selector   string   `json:"selector"`
	Coordinate string   `json:"coordinate"`
	Radius     int      `json:"radius"`
	BG         string   `json:"bg"`
	Focusable  bool     `json:"focusable"`
	Composite  bool     `json:"composite,omitempty"`
	Children   []string `json:"children,omitempty"`
	Href       string   `json:"href,omitempty"`
	External   bool     `json:"external,omitempty"`
}

// Section groups targets in the editor stage.
type Section struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	TestID string `json:"testid"`
	Hint   string `json:"hint"`
}

// Catalog is the server-side registry mirrored by web/catalog.json.
type Catalog struct {
	CatalogVersion string    `json:"catalogVersion"`
	Schema         string    `json:"schema"`
	Sections       []Section `json:"sections"`
	Targets        []Target  `json:"targets"`
}

// Filters narrow the round's target list after the user updates filters.
type Filters struct {
	Kinds         []string `json:"kinds"`
	Query         string   `json:"query"`
	FocusableOnly bool     `json:"focusableOnly"`
}

// Selection is the currently selected object in the round console.
type Selection struct {
	ObjectID string `json:"objectId"`
}

// FaultConfig drives delayed exceptions. Mode is off|fail-once|always.
type FaultConfig struct {
	Mode   string `json:"mode"`
	AtSeq  int    `json:"atSeq"`
	Code   string `json:"code"`
	Reason string `json:"reason"`
}

// Config is the mock server policy shared by every round.
type Config struct {
	DelayMS int         `json:"delayMs"`
	Fault   FaultConfig `json:"fault"`
}

// ErrorPoint pinpoints where an operation failed.
type ErrorPoint struct {
	Seq        int    `json:"seq"`
	RoundID    string `json:"roundId"`
	Section    string `json:"section"`
	TargetID   string `json:"targetId"`
	Coordinate string `json:"coordinate"`
	Property   string `json:"property"`
	Code       string `json:"code"`
	Reason     string `json:"reason"`
	At         string `json:"at"`
	Attempt    int    `json:"attempt"`
}

// Observation is the real-browser ring measurement reported after focusing.
type Observation struct {
	Focused       bool    `json:"focused"`
	OutlineColor  string  `json:"outlineColor"`
	OutlineWidth  int     `json:"outlineWidth"`
	OutlineStyle  string  `json:"outlineStyle"`
	OutlineOffset int     `json:"outlineOffset"`
	RatioSurface  float64 `json:"ratioSurface"`
	OcclusionPct  float64 `json:"occlusionPct"`
}

// Op is one ledger row: one focus-cycle operation on one target. Every row
// records the source theme version and the error point (null on success).
type Op struct {
	Seq           int          `json:"seq"`
	RoundID       string       `json:"roundId"`
	Attempt       int          `json:"attempt"`
	Kind          string       `json:"kind"`
	Target        Target       `json:"target"`
	SourceVersion string       `json:"sourceVersion"`
	Context       RoundContext `json:"context"`
	Status        string       `json:"status"`
	LatencyMS     int          `json:"latencyMs"`
	ErrorPoint    *ErrorPoint  `json:"errorPoint,omitempty"`
	Observation   *Observation `json:"observation,omitempty"`
	RecordedAt    string       `json:"recordedAt"`
}

// RoundContext is the selection/filter snapshot attached to every op so a
// later selection or filter change never rewrites earlier rounds.
type RoundContext struct {
	Selection Selection `json:"selection"`
	Filters   Filters   `json:"filters"`
}

// SourceRef identifies where a diff expectation came from.
type SourceRef struct {
	Type    string `json:"type"`
	Version string `json:"version"`
	Mode    string `json:"mode"`
	Token   string `json:"token"`
	RoundID string `json:"roundId,omitempty"`
}

// TodoCoord is the actionable coordinate for a follow-up fix.
type TodoCoord struct {
	Section    string `json:"section"`
	TargetID   string `json:"targetId"`
	Selector   string `json:"selector"`
	Property   string `json:"property"`
	Coordinate string `json:"coordinate"`
}

// DiffItem is one discrepancy listed by a round, carrying source and todo.
type DiffItem struct {
	ID       string    `json:"id"`
	Seq      int       `json:"seq"`
	Severity string    `json:"severity"`
	Kind     string    `json:"kind"`
	Message  string    `json:"message"`
	Source   SourceRef `json:"source"`
	Todo     TodoCoord `json:"todo"`
	Status   string    `json:"status"`
}

// RecoveryRecord describes one recovery action.
type RecoveryRecord struct {
	At       string `json:"at"`
	FromSeq  int    `json:"fromSeq"`
	Strategy string `json:"strategy"`
	Attempt  int    `json:"attempt"`
	Note     string `json:"note"`
}

// Round is the aggregate focus-wheel round state.
type Round struct {
	ID            string           `json:"id"`
	Status        string           `json:"status"`
	CreatedAt     string           `json:"createdAt"`
	UpdatedAt     string           `json:"updatedAt"`
	SourceVersion string           `json:"sourceVersion"`
	Mode          theme.Mode       `json:"mode"`
	Outline       theme.Outline    `json:"outline"`
	Context       RoundContext     `json:"context"`
	Planned       []Target         `json:"planned"`
	Ops           []Op             `json:"ops"`
	Diffs         []DiffItem       `json:"diffs"`
	Recovery      []RecoveryRecord `json:"recovery"`
	ErrorPoint    *ErrorPoint      `json:"errorPoint,omitempty"`
	Fault         FaultConfig      `json:"fault"`
	DelayMS       int              `json:"delayMs"`
	FaultConsumed bool             `json:"faultConsumed"`
}

// CreateRequest is the body of POST /api/focus-rounds.
type CreateRequest struct {
	Selection     Selection     `json:"selection"`
	Filters       Filters       `json:"filters"`
	SourceVersion string        `json:"sourceVersion"`
	Mode          theme.Mode    `json:"mode"`
	Outline       theme.Outline `json:"outline"`
	DelayMS       int           `json:"delayMs"`
	Fault         *FaultConfig  `json:"fault"`
}

// OpRequest is the body of POST /api/focus-rounds/{id}/ops.
type OpRequest struct {
	Seq           int          `json:"seq"`
	Attempt       int          `json:"attempt"`
	SourceVersion string       `json:"sourceVersion"`
	Observation   *Observation `json:"observation"`
}

// RecoverRequest is the body of POST /api/focus-rounds/{id}/recover.
type RecoverRequest struct {
	Strategy string `json:"strategy"`
	Note     string `json:"note"`
}

// APIError is the structured exception reason returned with non-2xx codes.
type APIError struct {
	Code       string      `json:"code"`
	Message    string      `json:"message"`
	Reason     string      `json:"reason"`
	Coordinate string      `json:"coordinate,omitempty"`
	ErrorPoint *ErrorPoint `json:"errorPoint,omitempty"`
}

func (e *APIError) Error() string { return e.Code + ": " + e.Reason }
