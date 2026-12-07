package simulator

// StepRange is a contiguous presentation window over a scenario's steps.
type StepRange struct {
	Op       string `json:"op"`
	FromSeq  int    `json:"fromSeq"`
	ToSeq    int    `json:"toSeq"`
	Count    int    `json:"count"`
	StepSeqs []int  `json:"stepSeqs"`
}

// FilterSteps narrows the displayed step range by operation. It only adjusts
// the presentation window: the scenario, its checksums and oracle verdicts are
// never rewritten, so a failed step cannot corrupt later replay.
func FilterSteps(sc Scenario, ops []string) []StepRange {
	wanted := map[string]bool{}
	for _, op := range ops {
		wanted[op] = true
	}
	rangesByOp := map[string]*StepRange{}
	order := []string{}
	for _, step := range sc.Steps {
		if !wanted[step.Op] {
			continue
		}
		r, ok := rangesByOp[step.Op]
		if !ok {
			r = &StepRange{Op: step.Op, FromSeq: step.Seq, ToSeq: step.Seq}
			rangesByOp[step.Op] = r
			order = append(order, step.Op)
		}
		r.ToSeq = step.Seq
		r.Count++
		r.StepSeqs = append(r.StepSeqs, step.Seq)
	}
	out := make([]StepRange, 0, len(order))
	for _, op := range order {
		out = append(out, *rangesByOp[op])
	}
	return out
}

// Replay regenerates the scenario from its seed and confirms the checksum still
// matches the recorded artifact. Replays are safe to repeat locally.
func Replay(recorded Scenario) (stable bool, regenerated Scenario) {
	regenerated = Generate(recorded.Seed)
	stable = regenerated.Checksum == recorded.Checksum
	return stable, regenerated
}

// Retry repeats regeneration and returns every observed checksum. Stable
// simulations return a single unique checksum regardless of attempt count.
func Retry(seed int64, attempts int) []string {
	if attempts < 1 {
		attempts = 1
	}
	seen := []string{}
	for i := 0; i < attempts; i++ {
		seen = append(seen, Generate(seed).Checksum)
	}
	return seen
}
