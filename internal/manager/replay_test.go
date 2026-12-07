package manager

import (
	"testing"

	"slotfallback/internal/simulator"
)

// TestReplayAfterImportFoldsIntoHistory mirrors the requirement: when old
// data is imported or replayed, the late result moves into history and any
// later re-processing keeps the final confirmation.
func TestReplayAfterImportFoldsIntoHistory(t *testing.T) {
	m := New([]string{"header", "footer"})

	// First import establishes the final confirmation.
	first := sampleEntry("final-1", "header", simulator.KindUpsert, "最终版本", simulator.SourceImport, 10)
	if status := m.Process(first); status != StatusApplied {
		t.Fatalf("initial import status = %s", status)
	}

	sim := simulator.New(11, 100)
	for i := 0; i < 3; i++ {
		late := sim.Replay(first)
		if status := m.Process(late); status != StatusReplayed {
			t.Fatalf("replay %d status = %s", i, status)
		}
	}

	snap := m.Snapshot()
	if got := snap.Active["header"]; got.EntryID != "final-1" || got.Content != "最终版本" {
		t.Fatalf("final confirmation changed: %+v", got)
	}
	replayed := 0
	for _, item := range snap.History {
		if item.Status == StatusReplayed {
			replayed++
			if item.Reason != ReasonLateResult {
				t.Fatalf("replayed item reason = %s", item.Reason)
			}
			if item.Source != simulator.SourceReplay {
				t.Fatalf("replayed item source = %s", item.Source)
			}
		}
	}
	if replayed != 3 {
		t.Fatalf("want 3 late results in history, got %d", replayed)
	}

	// Re-processing the same original entry again must still keep the decision.
	again := sampleEntry("final-1", "header", simulator.KindUpsert, "最终版本", simulator.SourceImport, 200)
	_ = m.Process(again)
	if got := m.Snapshot().Active["header"]; got.EntryID != "final-1" {
		t.Fatalf("re-processing did not keep the final confirmation: %+v", got)
	}
}

func TestReplayForRemovedSlotStaysInHistory(t *testing.T) {
	m := New([]string{"header"})
	first := sampleEntry("a", "header", simulator.KindUpsert, "x", simulator.SourceFeed, 1)
	m.Process(first)
	m.Process(sampleEntry("r", "header", simulator.KindRemove, "x", simulator.SourceFeed, 2))

	replay := sampleEntry("rr", "header", simulator.KindReplay, "stale", simulator.SourceReplay, 3)
	replay.ReplayOf = "a"
	if status := m.Process(replay); status != StatusReplayed {
		t.Fatalf("status = %s", status)
	}
	if _, active := m.Snapshot().Active["header"]; active {
		t.Fatal("removed slot must not be resurrected by a replay")
	}
}
