package samples

func reducedMotionCheckpoints() []Checkpoint {
	return []Checkpoint{
		{
			ID:         "cp-0",
			AfterPhase: "",
			Sequence:   0,
			Elements: []ElementState{
				element("banner", "hidden", "hidden", map[string]string{"opacity": "0"}, false),
			},
		},
		{
			ID:         "cp-final",
			AfterPhase: PhaseExit,
			Sequence:   1,
			Elements: []ElementState{
				element("banner", "hidden", "hidden", map[string]string{"opacity": "0"}, false),
			},
		},
	}
}

func cancelCheckpoints() []Checkpoint {
	return []Checkpoint{
		{
			ID:         "cp-0",
			AfterPhase: "",
			Sequence:   0,
			Elements: []ElementState{
				element("toast", "hidden", "hidden", map[string]string{"opacity": "0"}, false),
			},
		},
		{
			ID:         "cp-1",
			AfterPhase: PhaseEnter,
			Sequence:   1,
			Elements: []ElementState{
				element("toast", "active", "active", map[string]string{"opacity": "1"}, true),
			},
		},
	}
}

// Extra returns the reduced-motion and cancellation samples separately so the
// core interruption table stays small and easy to scan.
func Extra() []Sample {
	return []Sample{
		{
			ID:          "reduced-motion",
			Title:       "Reduced motion jumps to final state",
			Description: "No entrance or wait timers run; the banner lands directly in its final operable state.",
			Phases: []PhaseSpec{
				{Phase: PhaseEnter, DelayMS: 0, Note: "applied instantly"},
				{Phase: PhaseWait, DelayMS: 0, Note: "skipped entirely"},
				{Phase: PhaseExit, DelayMS: 0, Note: "applied instantly"},
			},
			Checkpoints:        reducedMotionCheckpoints(),
			InterruptAfter:     PhaseWait,
			RollbackCheckpoint: "cp-final",
			ReducedMotion:      true,
		},
		{
			ID:          "cancel-releases-resources",
			Title:       "Cancellation releases timers and styles",
			Description: "Cancelling during the wait releases the hold timer and removes inline style ownership.",
			Phases: []PhaseSpec{
				{Phase: PhaseEnter, DelayMS: 200},
				{Phase: PhaseWait, DelayMS: 4000},
				{Phase: PhaseExit, DelayMS: 180},
			},
			Checkpoints:        cancelCheckpoints(),
			InterruptAfter:     PhaseWait,
			RollbackCheckpoint: "cp-0",
			CancelPath:         true,
		},
	}
}

// ByID finds a sample across All and Extra, returning false when unknown.
func ByID(id string) (Sample, bool) {
	for _, group := range [][]Sample{All(), Extra()} {
		for _, sample := range group {
			if sample.ID == id {
				return sample, true
			}
		}
	}
	return Sample{}, false
}
