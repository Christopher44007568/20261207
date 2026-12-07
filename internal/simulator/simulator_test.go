package simulator

import "testing"

func TestBatchIsDeterministicAndUsesContractFields(t *testing.T) {
	a := New(42, 1000).Batch([]string{"header", "footer"}, 8)
	b := New(42, 1000).Batch([]string{"header", "footer"}, 8)
	if len(a) != 8 {
		t.Fatalf("want 8 entries, got %d", len(a))
	}
	for i := range a {
		if a[i].EntryID != b[i].EntryID || a[i].Content != b[i].Content || a[i].At != b[i].At {
			t.Fatalf("simulator is not deterministic at index %d", i)
		}
		if a[i].EntryID == "" || a[i].SlotName == "" || a[i].Source == "" || a[i].At == 0 {
			t.Fatalf("entry %d is missing contract fields: %+v", i, a[i])
		}
		if a[i].Layer < 1 || a[i].Layer > 3 {
			t.Fatalf("layer out of range: %d", a[i].Layer)
		}
	}
}

func TestEdgeCasesCoverSkipDuplicateMissingReplay(t *testing.T) {
	sim := New(7, 100)
	entries := sim.EdgeCases(map[string]bool{"header": true, "footer": true})
	kinds := map[string]int{}
	for _, e := range entries {
		kinds[e.Kind]++
	}
	for _, want := range []string{KindUpsert, KindMissing, KindReplay} {
		if kinds[want] == 0 {
			t.Fatalf("edge case batch missing kind %s: %v", want, kinds)
		}
	}
}

func TestReplayKeepsOriginalReference(t *testing.T) {
	sim := New(3, 50)
	original := sim.Batch([]string{"header"}, 1)[0]
	replay := sim.Replay(original)
	if replay.ReplayOf != original.EntryID || replay.Kind != KindLate {
		t.Fatalf("replay contract broken: %+v", replay)
	}
}
