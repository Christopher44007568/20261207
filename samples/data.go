package samples

func element(id, visual, business string, style map[string]string, timer bool) ElementState {
	return ElementState{
		ElementID:   id,
		VisualState: visual,
		Business:    business,
		Style:       style,
		TimerHeld:   timer,
	}
}

func cardScenarios() []Checkpoint {
	return []Checkpoint{
		{
			ID:         "cp-0",
			AfterPhase: "",
			Sequence:   0,
			Elements: []ElementState{
				element("card-a", "hidden", "hidden", map[string]string{"opacity": "0", "transform": "translateY(12px)"}, false),
				element("card-b", "hidden", "hidden", map[string]string{"opacity": "0", "transform": "translateY(12px)"}, false),
			},
		},
		{
			ID:         "cp-1",
			AfterPhase: PhaseEnter,
			Sequence:   1,
			Elements: []ElementState{
				element("card-a", "active", "active", map[string]string{"opacity": "1", "transform": "none"}, false),
				element("card-b", "active", "active", map[string]string{"opacity": "1", "transform": "none"}, false),
			},
		},
		{
			ID:         "cp-2",
			AfterPhase: PhaseExit,
			Sequence:   2,
			Elements: []ElementState{
				element("card-a", "hidden", "hidden", map[string]string{"opacity": "0", "transform": "translateY(12px)"}, false),
				element("card-b", "hidden", "hidden", map[string]string{"opacity": "0", "transform": "translateY(12px)"}, false),
			},
		},
	}
}

func cardPhases() []PhaseSpec {
	return []PhaseSpec{
		{Phase: PhaseEnter, DelayMS: 240, Note: "staggered entrance of both cards"},
		{Phase: PhaseWait, DelayMS: 1600, Note: "elements remain operable while waiting"},
		{Phase: PhaseExit, DelayMS: 200, Note: "staggered exit of both cards"},
	}
}

// All returns every built-in interruption-path sample. The returned slice and
// its contents must be treated as read-only.
func All() []Sample {
	return []Sample{
		{
			ID:                 "interrupt-enter",
			Title:              "Interrupt during entrance",
			Description:        "User navigates away while cards are entering; roll back to the pre-enter checkpoint.",
			Phases:             cardPhases(),
			Checkpoints:        cardScenarios(),
			InterruptAfter:     PhaseEnter,
			RollbackCheckpoint: "cp-0",
		},
		{
			ID:                 "interrupt-wait",
			Title:              "Interrupt during wait",
			Description:        "User acts while cards are held; the wait timer is released and state stays at cp-1.",
			Phases:             cardPhases(),
			Checkpoints:        cardScenarios(),
			InterruptAfter:     PhaseWait,
			RollbackCheckpoint: "cp-1",
		},
		{
			ID:                 "interrupt-exit",
			Title:              "Interrupt during exit",
			Description:        "User cancels the dismissal while cards are exiting; restore the post-enter checkpoint.",
			Phases:             cardPhases(),
			Checkpoints:        cardScenarios(),
			InterruptAfter:     PhaseExit,
			RollbackCheckpoint: "cp-1",
		},
	}
}
