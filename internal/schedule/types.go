// Package schedule implements the fixed-field fixture, the three density
// geometry presets and the multi-density stage workflow used by the local
// Go request proxy. The browser mirrors the same geometry rules in
// web/js/grid-core.js; time values are never rewritten by density changes.
package schedule

import "time"

// StageID is the stable identifier of the "多密度排期网格" stage.
const StageID = "multi-density-grid"

// StageName is the Chinese display name of the stage.
const StageName = "多密度排期网格"

// Version is the contract version returned on every stage response.
const Version = "sched-grid/v1.3.0"

// DefaultFailureNode is the pipeline node used for failure injection.
const DefaultFailureNode = "build-layout"

// FixedFields is the exact field set every grid event carries. The proxy
// returns this same set on every request so repeated local tests are stable.
var FixedFields = []string{
	"id", "title", "resourceId", "resourceName", "category",
	"status", "startAt", "endAt", "priority",
}

// ResponseFields is the exact top-level field set of the grid envelope.
var ResponseFields = []string{
	"requestId", "stageId", "stageName", "source", "version",
	"failureNode", "fieldSet", "density", "window", "resources",
	"events", "layout", "history", "confirmation", "generatedAt",
}

// Density identifiers.
const (
	DensityCompact  = "compact"
	DensityStandard = "standard"
	DensityLoose    = "loose"
)

// Density is one of compact / standard / loose.
type Density string

// Valid reports whether d is a supported density.
func (d Density) Valid() bool {
	switch d {
	case DensityCompact, DensityStandard, DensityLoose:
		return true
	default:
		return false
	}
}

// NormalizeDensity returns d when valid, otherwise the standard preset.
func NormalizeDensity(d string) Density {
	parsed := Density(d)
	if parsed.Valid() {
		return parsed
	}
	return DensityStandard
}

// Event is one scheduled block. JSON tags are the fixed contract fields.
type Event struct {
	ID           string    `json:"id"`
	Title        string    `json:"title"`
	ResourceID   string    `json:"resourceId"`
	ResourceName string    `json:"resourceName"`
	Category     string    `json:"category"`
	Status       string    `json:"status"`
	StartAt      time.Time `json:"startAt"`
	EndAt        time.Time `json:"endAt"`
	Priority     string    `json:"priority"`
}

// Resource is one grid row (a room / studio / workstation).
type Resource struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
}

// Source describes the origin object of the stage data. It is one of the
// three mandatory stage identity fields (source / version / failureNode).
type Source struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Label   string `json:"label"`
	URI     string `json:"uri"`
	Removed bool   `json:"removed"`
}

// Filters are the client-side filter conditions. They never mutate event
// times and never clear the selected stable id.
type Filters struct {
	Category   string `json:"category"`
	ResourceID string `json:"resourceId"`
	Query      string `json:"query"`
	Status     string `json:"status"`
}

// DensitySpec is the presentation-only tuning for one density. Only row
// height, time scale and block density live here; event times stay untouched.
type DensitySpec struct {
	ID            Density `json:"id"`
	Label         string  `json:"label"`
	RowHeight     int     `json:"rowHeight"`
	HeaderHeight  int     `json:"headerHeight"`
	GutterWidth   int     `json:"gutterWidth"`
	PxPerHour     float64 `json:"pxPerHour"`
	MajorMinutes  int     `json:"majorMinutes"`
	MinorMinutes  int     `json:"minorMinutes"`
	BlockPadding  int     `json:"blockPadding"`
	BlockFontSize int     `json:"blockFontSize"`
	LaneGap       int     `json:"laneGap"`
	ShowSubtitle  bool    `json:"showSubtitle"`
	CompactLabels bool    `json:"compactLabels"`
}

// Block is the positioned rectangle for one event inside the grid. All
// horizontal geometry is derived from the real start/end times.
type Block struct {
	EventID    string  `json:"eventId"`
	ResourceID string  `json:"resourceId"`
	RowIndex   int     `json:"rowIndex"`
	Lane       int     `json:"lane"`
	LaneCount  int     `json:"laneCount"`
	Left       float64 `json:"left"`
	Width      float64 `json:"width"`
	Top        float64 `json:"top"`
	Height     float64 `json:"height"`
	StartMs    int64   `json:"startMs"`
	EndMs      int64   `json:"endMs"`
}

// GridLayout is the full positioned grid for one density/filter/selection.
type GridLayout struct {
	Density      Density   `json:"density"`
	WindowStart  time.Time `json:"windowStart"`
	WindowEnd    time.Time `json:"windowEnd"`
	TimeWidth    float64   `json:"timeWidth"`
	CanvasWidth  float64   `json:"canvasWidth"`
	CanvasHeight float64   `json:"canvasHeight"`
	Blocks       []Block   `json:"blocks"`
	Ticks        []Tick    `json:"ticks"`
}

// Tick is one time axis tick.
type Tick struct {
	Minutes int     `json:"minutes"`
	Label   string  `json:"label"`
	X       float64 `json:"x"`
	Major   bool    `json:"major"`
}

// StageDescriptor is the mandatory stage identity triple plus pipeline nodes.
type StageDescriptor struct {
	StageID      string   `json:"stageId"`
	StageName    string   `json:"stageName"`
	Source       Source   `json:"source"`
	Version      string   `json:"version"`
	FailureNode  string   `json:"failureNode"`
	FailureNodes []string `json:"failureNodes"`
	FieldSet     []string `json:"fieldSet"`
}

// HistoryEntry is one archived response / guard decision in the stage history.
type HistoryEntry struct {
	ID         string         `json:"id"`
	At         time.Time      `json:"at"`
	Kind       string         `json:"kind"`
	Reason     string         `json:"reason"`
	RequestID  string         `json:"requestId,omitempty"`
	Source     string         `json:"source,omitempty"`
	Version    string         `json:"version,omitempty"`
	EventCount int            `json:"eventCount,omitempty"`
	Detail     string         `json:"detail,omitempty"`
	Snapshot   map[string]any `json:"snapshot,omitempty"`
}

// Confirmation records a completed explicit confirmation; late responses may
// never overwrite it.
type Confirmation struct {
	ID         string    `json:"id"`
	SelectedID string    `json:"selectedId"`
	At         time.Time `json:"at"`
	Source     string    `json:"source"`
	Version    string    `json:"version"`
	TokenID    int       `json:"tokenId"`
}

// GridResponse is the fixed-field envelope returned by the proxy.
type GridResponse struct {
	RequestID    string         `json:"requestId"`
	StageID      string         `json:"stageId"`
	StageName    string         `json:"stageName"`
	Source       Source         `json:"source"`
	Version      string         `json:"version"`
	FailureNode  string         `json:"failureNode"`
	FieldSet     []string       `json:"fieldSet"`
	Density      Density        `json:"density"`
	Window       Window         `json:"window"`
	Resources    []Resource     `json:"resources"`
	Events       []Event        `json:"events"`
	Layout       GridLayout     `json:"layout"`
	History      []HistoryEntry `json:"history"`
	Confirmation *Confirmation  `json:"confirmation"`
	GeneratedAt  time.Time      `json:"generatedAt"`
}

// Window is the fixed visible time range of the fixture day.
type Window struct {
	Start time.Time `json:"start"`
	End   time.Time `json:"end"`
}

// StageError is the normalized error shape with the failing node.
type StageError struct {
	Code        string `json:"code"`
	Message     string `json:"error"`
	FailureNode string `json:"failureNode"`
	AtStep      string `json:"atStep"`
	Source      string `json:"source,omitempty"`
}

func (e *StageError) Error() string { return e.Message }
