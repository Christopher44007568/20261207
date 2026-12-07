package simulator

import "testing"

func TestGenerateIsDeterministic(t *testing.T) {
	first := Generate(20261207)
	for attempt := 0; attempt < 5; attempt++ {
		again := Generate(20261207)
		if again.Checksum != first.Checksum {
			t.Fatalf("attempt %d checksum drift: %s != %s", attempt, again.Checksum, first.Checksum)
		}
	}
	if Checksum(first) != first.Checksum {
		t.Fatal("checksum must be reproducible from scenario content")
	}
}

func TestDifferentSeedsProduceIndependentIdentities(t *testing.T) {
	a := Generate(20261207)
	b := Generate(777)
	if a.ID == b.ID || a.Checksum == b.Checksum {
		t.Fatal("distinct seeds need independent scenario identities")
	}
	runA := a.Steps[6].RunID
	runB := b.Steps[6].RunID
	if runA == runB {
		t.Fatal("retargeted runs must receive independent run identities")
	}
}

func TestReplayStableAcrossRetries(t *testing.T) {
	recorded := Generate(20261207)
	stable, regenerated := Replay(recorded)
	if !stable {
		t.Fatalf("replay diverged: %s != %s", regenerated.Checksum, recorded.Checksum)
	}
	checksums := Retry(20261207, 6)
	unique := map[string]bool{}
	for _, sum := range checksums {
		unique[sum] = true
	}
	if len(unique) != 1 {
		t.Fatalf("local retries produced %d distinct checksums", len(unique))
	}
}

func TestStaleStepMovesNoFocus(t *testing.T) {
	sc := Generate(20261207)
	stale := sc.Steps[7]
	if !stale.Expect.Stale || stale.Expect.Announced {
		t.Fatal("stale updates must be fenced without announcements")
	}
	if stale.Expect.FocusID != stale.PreviousFocusID || stale.Expect.FinalFocusCount != 0 {
		t.Fatal("stale updates must not move focus")
	}
}

func TestFailedOperationReturnsToTrigger(t *testing.T) {
	sc := Generate(20261207)
	saveFailed := sc.Steps[1]
	if saveFailed.Expect.Behavior != "return_trigger" || saveFailed.Expect.FocusID != saveFailed.TriggerID {
		t.Fatal("save failure must return focus to the triggering control")
	}
	filterFailed := sc.Steps[9]
	if filterFailed.Expect.Behavior != "return_trigger" || filterFailed.Expect.FocusID != filterFailed.TriggerID {
		t.Fatal("filter failure must return focus to the triggering control")
	}
}

func TestRemovalNeverJumpsToTop(t *testing.T) {
	sc := Generate(20261207)
	for _, index := range []int{3, 5} {
		step := sc.Steps[index]
		if step.Expect.Behavior != "nearest_same_kind" {
			t.Fatalf("step %d expected nearest_same_kind, got %s", step.Seq, step.Expect.Behavior)
		}
		if step.Expect.FocusID == "" || step.Expect.FocusID == "page-top" {
			t.Fatalf("step %d focus must relocate, never jump to top", step.Seq)
		}
		if !step.Expect.Announced {
			t.Fatalf("step %d must explain the relocation to screen readers", step.Seq)
		}
	}
}

func TestFilterOnlyAdjustsDisplayRange(t *testing.T) {
	sc := Generate(20261207)
	before := Checksum(sc)
	ranges := FilterSteps(sc, []string{"filter", "filter_failed"})
	after := Checksum(sc)
	if before != after {
		t.Fatal("filtering must not mutate the scenario or its checksum")
	}
	if len(ranges) != 2 {
		t.Fatalf("expected two filter ranges, got %d", len(ranges))
	}
	total := 0
	for _, r := range ranges {
		if r.FromSeq > r.ToSeq || r.Count != len(r.StepSeqs) {
			t.Fatalf("invalid presentation range: %+v", r)
		}
		total += r.Count
	}
	if total != 3 {
		t.Fatalf("expected 3 filter-related steps in view, got %d", total)
	}
}

func TestSingleFinalFocusPerStep(t *testing.T) {
	sc := Generate(20261207)
	for _, step := range sc.Steps {
		if step.Stale {
			if step.Expect.FinalFocusCount != 0 {
				t.Fatalf("stale step %d must produce no focus change", step.Seq)
			}
			continue
		}
		if step.Expect.FinalFocusCount != 1 {
			t.Fatalf("step %d must settle on exactly one final focus", step.Seq)
		}
	}
}
