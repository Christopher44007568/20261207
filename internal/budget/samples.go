package budget

// VersionCase is one boundary fixture for semantic-version comparison.
type VersionCase struct {
	Name        string `json:"name"`
	Client      string `json:"client"`
	Required    string `json:"required"`
	WantCompare *int   `json:"wantCompare"`
	WantSatisfy *bool  `json:"wantSatisfy"`
	ParseError  bool   `json:"parseError"`
}

// StaleEpochCase documents which submissions are accepted once the observer
// has been torn down and re-created (font swap, visibility changes, ...).
type StaleEpochCase struct {
	Name         string `json:"name"`
	CurrentEpoch int64  `json:"currentEpoch"`
	SubmitEpoch  int64  `json:"submitEpoch"`
	Accepted     bool   `json:"accepted"`
	Reason       string `json:"reason"`
}

// BudgetCase is one boundary fixture for budget evaluation.
type BudgetCase struct {
	Name string          `json:"name"`
	Req  EvaluateRequest `json:"request"`
	Want EvaluateResult  `json:"want"`
}

// SampleSet bundles every fixture exposed by the Go test interface.
type SampleSet struct {
	VersionCases []VersionCase    `json:"versionCases"`
	BudgetCases  []BudgetCase     `json:"budgetCases"`
	StaleCases   []StaleEpochCase `json:"staleEpochCases"`
}

func ptrInt(i int) *int    { return &i }
func ptrBool(b bool) *bool { return &b }

// BoundarySamples returns the canonical fixtures. The same data drives both
// the unit tests and the HTTP test interface.
func BoundarySamples() SampleSet {
	return SampleSet{
		VersionCases: []VersionCase{
			{Name: "equal", Client: "1.2.3", Required: "1.2.3", WantCompare: ptrInt(0), WantSatisfy: ptrBool(true)},
			{Name: "patch-lower", Client: "1.2.2", Required: "1.2.3", WantCompare: ptrInt(-1), WantSatisfy: ptrBool(false)},
			{Name: "minor-beats-patch", Client: "1.3.0", Required: "1.2.9", WantCompare: ptrInt(1), WantSatisfy: ptrBool(true)},
			{Name: "major-boundary", Client: "2.0.0", Required: "1.9.9", WantCompare: ptrInt(1), WantSatisfy: ptrBool(true)},
			{Name: "prerelease-below-release", Client: "1.0.0-alpha", Required: "1.0.0", WantCompare: ptrInt(-1), WantSatisfy: ptrBool(false)},
			{Name: "prerelease-ordering", Client: "1.0.0-alpha.2", Required: "1.0.0-alpha.1", WantCompare: ptrInt(1), WantSatisfy: ptrBool(true)},
			{Name: "prerelease-shorter-set", Client: "1.0.0-alpha", Required: "1.0.0-alpha.1", WantCompare: ptrInt(-1), WantSatisfy: ptrBool(false)},
			{Name: "numeric-identifier-lower", Client: "1.0.0-alpha.1", Required: "1.0.0-alpha.beta", WantCompare: ptrInt(-1), WantSatisfy: ptrBool(false)},
			{Name: "build-metadata-ignored", Client: "1.0.0+build.1", Required: "1.0.0+build.2", WantCompare: ptrInt(0), WantSatisfy: ptrBool(true)},
			{Name: "v-prefix-accepted", Client: "v2.0.1", Required: "2.0.1", WantCompare: ptrInt(0), WantSatisfy: ptrBool(true)},
			{Name: "no-required-version", Client: "1.4.0", Required: "", WantCompare: nil, WantSatisfy: ptrBool(true)},
			{Name: "missing-patch", Client: "1.2", Required: "1.2.0", ParseError: true},
			{Name: "non-numeric-component", Client: "1.2.x", Required: "1.2.0", ParseError: true},
			{Name: "leading-zero-core", Client: "01.2.3", Required: "1.2.3", ParseError: true},
			{Name: "leading-zero-prerelease", Client: "1.0.0-01", Required: "1.0.0", ParseError: true},
			{Name: "empty", Client: "", Required: "1.0.0", ParseError: true},
		},
		BudgetCases: []BudgetCase{
			{
				Name: "empty-stable-set",
				Req:  EvaluateRequest{Budget: 2, WarningThreshold: 0.8},
				Want: EvaluateResult{Used: 0, Remaining: 2, Status: StatusOK},
			},
			{
				Name: "partial-ratio-under-budget",
				Req: EvaluateRequest{Budget: 2, WarningThreshold: 0.8, Paragraphs: []ParagraphUsage{
					{ParagraphID: "p1", Ratio: 0.5}, {ParagraphID: "p2", Ratio: 0.25},
				}},
				Want: EvaluateResult{Used: 0.75, Remaining: 1.25, Status: StatusOK},
			},
			{
				Name: "exact-equality-warns-but-is-not-over",
				Req: EvaluateRequest{Budget: 1, WarningThreshold: 0.8, Paragraphs: []ParagraphUsage{
					{ParagraphID: "p1", Ratio: 1},
				}},
				Want: EvaluateResult{Used: 1, Remaining: 0, Status: StatusWarning},
			},
			{
				Name: "warning-threshold-boundary",
				Req: EvaluateRequest{Budget: 2, WarningThreshold: 0.8, Paragraphs: []ParagraphUsage{
					{ParagraphID: "p1", Ratio: 1}, {ParagraphID: "p2", Ratio: 0.6},
				}},
				Want: EvaluateResult{Used: 1.6, Remaining: 0.4, Status: StatusWarning},
			},
			{
				Name: "just-over-budget",
				Req: EvaluateRequest{Budget: 1, WarningThreshold: 0.8, Paragraphs: []ParagraphUsage{
					{ParagraphID: "p1", Ratio: 1}, {ParagraphID: "p2", Ratio: 0.0001},
				}},
				Want: EvaluateResult{Used: 1.0001, Remaining: 0, OverBy: 0.0001, Status: StatusOver},
			},
			{
				Name: "ratio-above-one-is-clamped",
				Req: EvaluateRequest{Budget: 2, WarningThreshold: 0.8, Paragraphs: []ParagraphUsage{
					{ParagraphID: "p1", Ratio: 1.7},
				}},
				Want: EvaluateResult{Used: 1, Remaining: 1, Status: StatusOK},
			},
			{
				Name: "negative-ratio-is-clamped",
				Req: EvaluateRequest{Budget: 2, WarningThreshold: 0.8, Paragraphs: []ParagraphUsage{
					{ParagraphID: "p1", Ratio: -0.4},
				}},
				Want: EvaluateResult{Used: 0, Remaining: 2, Status: StatusOK},
			},
			{
				Name: "hidden-tab-pauses-counting",
				Req:  EvaluateRequest{Budget: 2, WarningThreshold: 0.8, Paragraphs: nil},
				Want: EvaluateResult{Used: 0, Remaining: 2, Status: StatusOK},
			},
		},
		StaleCases: []StaleEpochCase{
			{Name: "current-epoch-accepted", CurrentEpoch: 3, SubmitEpoch: 3, Accepted: true, Reason: "snapshot matches the active observer"},
			{Name: "stale-epoch-after-font-swap-rejected", CurrentEpoch: 4, SubmitEpoch: 3, Accepted: false, Reason: "observer was re-created after layout change; old visible set is stale"},
			{Name: "stale-epoch-after-visibility-resume-rejected", CurrentEpoch: 5, SubmitEpoch: 2, Accepted: false, Reason: "hidden page bumped the epoch; queued callbacks must be dropped"},
			{Name: "future-epoch-rejected", CurrentEpoch: 4, SubmitEpoch: 9, Accepted: false, Reason: "unknown epoch cannot be mapped to a current stable set"},
		},
	}
}
