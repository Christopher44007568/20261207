package guard

import "time"

// ScrollSession accumulates the frame samples of one scroll gesture. It owns
// the anchor/keyboard position at gesture start and guarantees that Finish
// produces exactly one settled Metric.
type ScrollSession struct {
	ID       string
	Version  int64
	RunID    string
	Anchor   ScrollAnchor
	Keyboard KeyboardPos
	samples  []Sample
	settled  *Metric
	started  time.Time
}

// NewScrollSession starts a gesture for the current run.
func NewScrollSession(id string, version int64, runID string, anchor ScrollAnchor, keyboard KeyboardPos) *ScrollSession {
	return &ScrollSession{
		ID:       id,
		Version:  version,
		RunID:    runID,
		Anchor:   anchor,
		Keyboard: keyboard,
		started:  time.Now(),
	}
}

// AddSample appends a frame observation. Samples never settle anything by
// themselves; they are folded once at finish.
func (s *ScrollSession) AddSample(sample Sample) {
	s.samples = append(s.samples, sample)
}

// SampleCount returns the number of accumulated samples.
func (s *ScrollSession) SampleCount() int {
	return len(s.samples)
}

// Settled returns the settled metric if the gesture was finished.
func (s *ScrollSession) Settled() *Metric {
	return s.settled
}

// Finish folds all samples into the single final metric. The render counter is
// cumulative so the last sample carries the gesture total; visible nodes and
// input latency are reported as peaks so a transient blow-out is not hidden
// by the final calm frame. Calling Finish again returns the same metric and
// does not create a second settlement.
func (s *ScrollSession) Finish() *Metric {
	if s.settled != nil {
		return s.settled
	}
	if len(s.samples) == 0 {
		s.settled = &Metric{
			ScrollID: s.ID, Version: s.Version, RunID: s.RunID,
			Samples: 0, SettledAt: time.Now(),
		}
		return s.settled
	}
	last := s.samples[len(s.samples)-1]
	peakNodes := last.VisibleNodes
	peakLatency := last.InputLatencyMS
	for _, sample := range s.samples {
		if sample.VisibleNodes > peakNodes {
			peakNodes = sample.VisibleNodes
		}
		if sample.InputLatencyMS > peakLatency {
			peakLatency = sample.InputLatencyMS
		}
	}
	s.settled = &Metric{
		ScrollID:       s.ID,
		Version:        s.Version,
		RunID:          s.RunID,
		RenderCalls:    last.RenderCalls,
		VisibleNodes:   peakNodes,
		InputLatencyMS: peakLatency,
		PeakLatencyMS:  peakLatency,
		Samples:        len(s.samples),
		SettledAt:      time.Now(),
	}
	return s.settled
}
