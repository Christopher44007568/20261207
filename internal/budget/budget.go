package budget

// Status is the budget state derived purely from the *current* stable
// intersection set; stale visible sets must never reach this function.
type Status string

const (
	StatusOK      Status = "ok"
	StatusWarning Status = "warning"
	StatusOver    Status = "over"
)

// ParagraphUsage is the current overlap ratio (0..1) of one paragraph.
type ParagraphUsage struct {
	ParagraphID string  `json:"paragraphId"`
	Ratio       float64 `json:"ratio"`
}

// EvaluateRequest carries one stable observation snapshot.
type EvaluateRequest struct {
	Budget           float64          `json:"budget"`
	WarningThreshold float64          `json:"warningThreshold"`
	Paragraphs       []ParagraphUsage `json:"paragraphs"`
}

// EvaluateResult is the budget verdict for the snapshot.
type EvaluateResult struct {
	Used      float64 `json:"used"`
	Remaining float64 `json:"remaining"`
	OverBy    float64 `json:"overBy"`
	Status    Status  `json:"status"`
}

// Evaluate sums the clamped overlap ratios of the current set and compares
// the total against the budget. Equality is not an overage.
func Evaluate(req EvaluateRequest) EvaluateResult {
	used := 0.0
	for _, p := range req.Paragraphs {
		used += clampRatio(p.Ratio)
	}

	res := EvaluateResult{
		Used:      round4(used),
		Remaining: round4(req.Budget - used),
	}
	switch {
	case used > req.Budget:
		res.Status = StatusOver
		res.OverBy = round4(used - req.Budget)
		res.Remaining = 0
	case req.WarningThreshold > 0 && used >= req.Budget*req.WarningThreshold:
		res.Status = StatusWarning
	default:
		res.Status = StatusOK
	}
	return res
}

func clampRatio(r float64) float64 {
	switch {
	case r < 0:
		return 0
	case r > 1:
		return 1
	default:
		return r
	}
}

func round4(f float64) float64 {
	if f < 0 {
		f = 0
	}
	return float64(int64(f*1e4+0.5)) / 1e4
}
