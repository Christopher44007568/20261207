package mockapi

import "time"

type Sample struct {
	Sampled bool     `json:"sampled"`
	Value   *float64 `json:"value"`
	Unit    string   `json:"unit,omitempty"`
	Reason  string   `json:"reason,omitempty"`
}

type LongTask struct {
	Sampled    bool    `json:"sampled"`
	DurationMs Sample  `json:"durationMs"`
	StartedAt  float64 `json:"startedAtMs"`
	Count      int     `json:"count"`
}

type LayoutShift struct {
	Sampled    bool     `json:"sampled"`
	Score      Sample   `json:"score"`
	OccurredAt float64  `json:"occurredAtMs"`
	Sources    []string `json:"sources"`
}

type RenderPhase struct {
	Name       string  `json:"name"`
	StartMs    float64 `json:"startMs"`
	DurationMs float64 `json:"durationMs"`
}

type RenderTrace struct {
	Sampled         bool          `json:"sampled"`
	InputToPaintMs  Sample        `json:"inputToPaintMs"`
	StyleLayoutMs   Sample        `json:"styleLayoutMs"`
	PaintMs         Sample        `json:"paintMs"`
	Phases          []RenderPhase `json:"phases"`
	FrameTimestamps []float64     `json:"frameTimestampsMs"`
}

type Effects struct {
	LongTaskMs    float64 `json:"longTaskMs"`
	LayoutShiftPx float64 `json:"layoutShiftPx"`
}

type Result struct {
	Revision      int         `json:"revision"`
	Immutable     bool        `json:"immutable"`
	SessionID     string      `json:"sessionId"`
	PageID        string      `json:"pageId"`
	InteractionID string      `json:"interactionId"`
	ScenarioID    string      `json:"scenarioId"`
	ScenarioLabel string      `json:"scenarioLabel"`
	CapturedAt    time.Time   `json:"capturedAt"`
	InputLatency  Sample      `json:"inputLatencyMs"`
	LongTask      LongTask    `json:"longTask"`
	LayoutShift   LayoutShift `json:"layoutShift"`
	Render        RenderTrace `json:"render"`
	Effects       Effects     `json:"effects"`
}

type Scenario struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Short       string `json:"short"`
	Description string `json:"description"`
	LatencyMs   int    `json:"latencyMs"`
	Tone        string `json:"tone"`
}

type Session struct {
	ID         string    `json:"id"`
	PageID     string    `json:"pageId"`
	ScenarioID string    `json:"scenarioId"`
	CreatedAt  time.Time `json:"createdAt"`
	Reason     string    `json:"reason"`
}
