// Package guard implements the 大表格滚动性能守卫 (virtualized large-table
// scroll performance guard) domain rules.
//
// The package is framework free: the HTTP layer in internal/server only maps
// JSON requests onto the Engine. Every rule named in the task is enforced
// here and covered by guard_test.go:
//
//   - one scroll gesture settles exactly one final Metric;
//   - strict mode over budget degrades non-critical draws only; data and
//     selection are never mutated;
//   - leaving strict mode restores the scroll anchor and keyboard position
//     and starts a fresh measurement version;
//   - async results are version checked on every rerun; stale results are
//     isolated instead of touching the current run;
//   - cancelled flow tasks keep identity-stamped staged records and can be
//     resumed from the same task identity.
package guard

import "time"

// Scenario names accepted by the test endpoint scenario switch.
const (
	ScenarioNormal       = "normal"
	ScenarioOverBudget   = "over-budget"
	ScenarioScrollSettle = "scroll-settle"
	ScenarioExitStrict   = "exit-strict"
	ScenarioLateResult   = "late-result"
	ScenarioCancelResume = "cancel-resume"
)

// Mode is the guard interaction mode reported to the UI.
const (
	ModeFull     = "full"     // complete interaction and all draws
	ModeDegraded = "degraded" // strict budget exceeded: non-critical draws cut
)

// Budget is the per-scroll performance budget. Values are deliberately small
// enough for the scripted over-budget scenario to trip them deterministically.
type Budget struct {
	MaxRenderCalls    int     `json:"maxRenderCalls"`
	MaxVisibleNodes   int     `json:"maxVisibleNodes"`
	MaxInputLatencyMS float64 `json:"maxInputLatencyMs"`
}

// DefaultBudget is used when strict mode is off.
func DefaultBudget() Budget {
	return Budget{MaxRenderCalls: 120, MaxVisibleNodes: 48, MaxInputLatencyMS: 24}
}

// StrictBudget is the tighter budget armed by the user's strict mode.
func StrictBudget() Budget {
	return Budget{MaxRenderCalls: 60, MaxVisibleNodes: 32, MaxInputLatencyMS: 16}
}

// Sample is one frame observation inside a scroll gesture. RenderCalls is the
// cumulative render-pass counter of the gesture, VisibleNodes is the number
// of mounted virtual row nodes at this frame and InputLatencyMS is the
// input-to-paint latency measured for the frame.
type Sample struct {
	RenderCalls    int     `json:"renderCalls"`
	VisibleNodes   int     `json:"visibleNodes"`
	InputLatencyMS float64 `json:"inputLatencyMs"`
	At             int64   `json:"at,omitempty"`
}

// Metric is the single settled result of one scroll gesture.
type Metric struct {
	ScrollID       string    `json:"scrollId"`
	Version        int64     `json:"version"`
	RunID          string    `json:"runId"`
	RenderCalls    int       `json:"renderCalls"`
	VisibleNodes   int       `json:"visibleNodes"`
	InputLatencyMS float64   `json:"inputLatencyMs"`
	PeakLatencyMS  float64   `json:"peakInputLatencyMs"`
	Samples        int       `json:"samples"`
	SettledAt      time.Time `json:"settledAt"`
}

// Breach describes one budget line that was exceeded.
type Breach struct {
	Metric string  `json:"metric"`
	Value  float64 `json:"value"`
	Limit  float64 `json:"limit"`
	Over   float64 `json:"over"`
}

// Evaluate returns every breached budget line for the metric.
func (b Budget) Evaluate(m Metric) []Breach {
	var breaches []Breach
	if m.RenderCalls > b.MaxRenderCalls {
		breaches = append(breaches, Breach{
			Metric: "renderCalls", Value: float64(m.RenderCalls), Limit: float64(b.MaxRenderCalls),
			Over: float64(m.RenderCalls - b.MaxRenderCalls),
		})
	}
	if m.VisibleNodes > b.MaxVisibleNodes {
		breaches = append(breaches, Breach{
			Metric: "visibleNodes", Value: float64(m.VisibleNodes), Limit: float64(b.MaxVisibleNodes),
			Over: float64(m.VisibleNodes - b.MaxVisibleNodes),
		})
	}
	latency := m.InputLatencyMS
	if m.PeakLatencyMS > latency {
		latency = m.PeakLatencyMS
	}
	if latency > b.MaxInputLatencyMS {
		breaches = append(breaches, Breach{
			Metric: "inputLatencyMs", Value: latency, Limit: b.MaxInputLatencyMS,
			Over: latency - b.MaxInputLatencyMS,
		})
	}
	return breaches
}

// DrawFeature identifies one non-critical paint feature that degradation may
// switch off. Every feature here is decorative or redundant work; the core
// row text, selection highlight, scroll window and keyboard focus are kept.
type DrawFeature string

const (
	DrawRowStripes    DrawFeature = "row-stripes"         // zebra background paints
	DrawRowShadows    DrawFeature = "row-shadows"         // elevated row shadows
	DrawRichCells     DrawFeature = "rich-cells"          // badges / sparklines / avatars
	DrawHoverFX       DrawFeature = "hover-effects"       // hover transitions and motion
	DrawOverscan      DrawFeature = "overscan-buffer"     // extra buffered rows
	DrawDecorGradient DrawFeature = "decorative-gradient" // header/background gradients
)

// AllDrawFeatures is the full interaction paint set restored when strict mode
// is exited or the metric is back within budget.
func AllDrawFeatures() []DrawFeature {
	return []DrawFeature{
		DrawRowStripes, DrawRowShadows, DrawRichCells,
		DrawHoverFX, DrawOverscan, DrawDecorGradient,
	}
}

// degradedFeaturesFor maps the breached budget lines to the non-critical
// draw features whose removal relieves that pressure. The union is returned.
func degradedFeaturesFor(breaches []Breach) []DrawFeature {
	disabled := map[DrawFeature]bool{}
	for _, breach := range breaches {
		switch breach.Metric {
		case "renderCalls":
			disabled[DrawRichCells] = true
			disabled[DrawOverscan] = true
			disabled[DrawRowShadows] = true
		case "visibleNodes":
			disabled[DrawOverscan] = true
			disabled[DrawRichCells] = true
		case "inputLatencyMs":
			disabled[DrawHoverFX] = true
			disabled[DrawDecorGradient] = true
			disabled[DrawRowShadows] = true
			disabled[DrawRowStripes] = true
		}
	}
	if len(disabled) == 0 {
		return nil
	}
	out := make([]DrawFeature, 0, len(disabled))
	for _, feature := range AllDrawFeatures() {
		if disabled[feature] {
			out = append(out, feature)
		}
	}
	return out
}

// KeptInteractions lists the interaction channels degradation must preserve.
var KeptInteractions = []string{
	"virtual-scroll", "keyboard-navigation", "row-selection", "data-rendering", "anchor-restore",
}

// ScrollAnchor locates the current scroll position in row coordinates so the
// table can restore the same anchor after a strict-mode exit re-measure.
type ScrollAnchor struct {
	FirstVisibleIndex int     `json:"firstVisibleIndex"`
	ScrollTop         float64 `json:"scrollTop"`
	ViewportHeight    float64 `json:"viewportHeight"`
	RowHeight         float64 `json:"rowHeight"`
}

// KeyboardPos is the current keyboard cursor position.
type KeyboardPos struct {
	FocusedRow int    `json:"focusedRow"`
	ActiveCell string `json:"activeCell,omitempty"`
}

// DegradationPlan is the guard decision for the current state. Its data and
// selection fields are observations of untouched state; the plan itself only
// carries paint flags.
type DegradationPlan struct {
	Active           bool          `json:"active"`
	Mode             string        `json:"mode"`
	Strict           bool          `json:"strict"`
	Reason           string        `json:"reason"`
	Breaches         []Breach      `json:"breaches"`
	DisabledDraws    []DrawFeature `json:"disabledDraws"`
	EnabledDraws     []DrawFeature `json:"enabledDraws"`
	KeptInteractions []string      `json:"keptInteractions"`
	DataRows         int           `json:"dataRows"`
	DataRetained     bool          `json:"dataRetained"`
	SelectionCount   int           `json:"selectionCount"`
	Selection        []int         `json:"selection"`
	Anchor           ScrollAnchor  `json:"anchor"`
	Keyboard         KeyboardPos   `json:"keyboard"`
	Version          int64         `json:"version"`
	UpdatedAt        time.Time     `json:"updatedAt"`
}

// RestoreSnapshot is returned when strict mode is exited. It carries the
// anchor and keyboard position the UI must re-apply together with the new
// measurement run started for the re-measurement.
type RestoreSnapshot struct {
	Reason    string       `json:"reason"`
	Anchor    ScrollAnchor `json:"anchor"`
	Keyboard  KeyboardPos  `json:"keyboard"`
	Selection []int        `json:"selection"`
	Version   int64        `json:"version"`
	RunID     string       `json:"runId"`
	Strict    bool         `json:"strict"`
	Mode      string       `json:"mode"`
}

// Row is one record of the virtualized table dataset. The guard never deletes
// or rewrites rows; degradation only changes which decorations are painted.
type Row struct {
	Index      int    `json:"index"`
	ID         string `json:"id"`
	Name       string `json:"name"`
	Department string `json:"department"`
	Score      int    `json:"score"`
	Status     string `json:"status"`
}

// LateResult is an async performance result rejected by version check and
// isolated from the current run.
type LateResult struct {
	ArrivedAt      time.Time      `json:"arrivedAt"`
	ResultVersion  int64          `json:"resultVersion"`
	CurrentVersion int64          `json:"currentVersion"`
	RunID          string         `json:"runId,omitempty"`
	Reason         string         `json:"reason"`
	Payload        map[string]any `json:"payload"`
}

// RunResult is an asynchronous measurement report submitted to a run.
type RunResult struct {
	Version        int64          `json:"version"`
	RunID          string         `json:"runId,omitempty"`
	RenderCalls    int            `json:"renderCalls,omitempty"`
	VisibleNodes   int            `json:"visibleNodes,omitempty"`
	InputLatencyMS float64        `json:"inputLatencyMs,omitempty"`
	Source         string         `json:"source,omitempty"`
	Payload        map[string]any `json:"payload,omitempty"`
}

// ResultAck reports whether a submitted result belongs to the current run.
type ResultAck struct {
	Accepted       bool   `json:"accepted"`
	Isolated       bool   `json:"isolated"`
	Reason         string `json:"reason,omitempty"`
	CurrentVersion int64  `json:"currentVersion"`
	CurrentRunID   string `json:"currentRunId"`
}

// RunInfo identifies the active measurement run after a rerun.
type RunInfo struct {
	Version int64  `json:"version"`
	RunID   string `json:"runId"`
	Reason  string `json:"reason"`
}
