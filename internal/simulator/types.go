package simulator

// Control mirrors the focusable control schema consumed by the JS relay.
type Control struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Label       string `json:"label"`
	Focusable   bool   `json:"focusable"`
	RegionID    string `json:"regionId"`
	IsContainer bool   `json:"isContainer,omitempty"`
	IsTrigger   bool   `json:"isTrigger,omitempty"`
}

// Region is one independently updating dynamic area.
type Region struct {
	ID         string    `json:"id"`
	Kind       string    `json:"kind"`
	Priority   int       `json:"priority"`
	Order      int       `json:"order"`
	FallbackID string    `json:"fallbackId"`
	Controls   []Control `json:"controls"`
	Removed    bool      `json:"removed,omitempty"`
}

// StepExpect is the Go oracle verdict for a single dynamic step.
type StepExpect struct {
	Behavior        string `json:"behavior"`
	FocusID         string `json:"focusId"`
	RegionID        string `json:"regionId,omitempty"`
	Announce        string `json:"announce"`
	Announced       bool   `json:"announced"`
	Stale           bool   `json:"stale,omitempty"`
	FinalFocusCount int    `json:"finalFocusCount"`
}

// Step is one replayable dynamic-region update.
type Step struct {
	Seq             int        `json:"seq"`
	RunID           string     `json:"runId"`
	Stale           bool       `json:"stale,omitempty"`
	Op              string     `json:"op"`
	Action          string     `json:"action,omitempty"`
	TriggerID       string     `json:"triggerId,omitempty"`
	UpdatedRegions  []string   `json:"updatedRegions"`
	PreviousFocusID string     `json:"previousFocusId"`
	RegionsBefore   []Region   `json:"regionsBefore"`
	RegionsAfter    []Region   `json:"regionsAfter"`
	Expect          StepExpect `json:"expect"`
}

// Scenario is a fully deterministic, replayable dynamic-region session.
type Scenario struct {
	ID          string `json:"id"`
	Seed        int64  `json:"seed"`
	Description string `json:"description"`
	Initial     struct {
		FocusID string   `json:"focusId"`
		Regions []Region `json:"regions"`
	} `json:"initial"`
	Steps    []Step `json:"steps"`
	Checksum string `json:"checksum"`
}

// Manifest indexes every generated scenario for replay/filter commands.
type Manifest struct {
	GeneratedAt string          `json:"generatedAt"`
	Scenarios   []ManifestEntry `json:"scenarios"`
}

type ManifestEntry struct {
	ID       string `json:"id"`
	File     string `json:"file"`
	Seed     int64  `json:"seed"`
	Checksum string `json:"checksum"`
	Steps    int    `json:"steps"`
}
