package simulator

import "testing"

func TestRetryStableForMultipleSeeds(t *testing.T) {
	for _, seed := range []int64{1, 42, 20261207, 987654321} {
		checksums := Retry(seed, 4)
		unique := map[string]bool{}
		for _, sum := range checksums {
			unique[sum] = true
		}
		if len(unique) != 1 {
			t.Fatalf("seed %d produced unstable checksums: %v", seed, checksums)
		}
	}
}

func TestFilterUnknownOpReturnsEmptyRange(t *testing.T) {
	sc := Generate(20261207)
	ranges := FilterSteps(sc, []string{"does_not_exist"})
	if len(ranges) != 0 {
		t.Fatalf("unknown ops must yield an empty view, got %+v", ranges)
	}
}

func TestEveryStepCarriesReplayInputs(t *testing.T) {
	sc := Generate(20261207)
	if len(sc.Steps) < 10 {
		t.Fatalf("expected a rich scenario, got %d steps", len(sc.Steps))
	}
	for _, step := range sc.Steps {
		if step.RunID == "" {
			t.Fatalf("step %d lacks a run identity", step.Seq)
		}
		if len(step.RegionsBefore) == 0 || len(step.RegionsAfter) == 0 {
			t.Fatalf("step %d must carry before/after snapshots for replay", step.Seq)
		}
		if len(step.UpdatedRegions) == 0 {
			t.Fatalf("step %d must name updated regions", step.Seq)
		}
		if step.Expect.FocusID == "" && !step.Stale {
			t.Fatalf("step %d must always resolve a focus target", step.Seq)
		}
	}
}

func TestScenarioChecksumCoversEveryStep(t *testing.T) {
	sc := Generate(20261207)
	original := sc.Checksum
	sc.Steps[0].Expect.FocusID = "tampered"
	if Checksum(sc) == original {
		t.Fatal("checksum must change when a step verdict is tampered with")
	}
}
