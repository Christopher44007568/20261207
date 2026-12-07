package manager

import (
	"testing"

	"slotfallback/internal/simulator"
)

func sampleEntry(id, slot, kind, content, source string, at int64) simulator.Entry {
	return simulator.Entry{
		EntryID: id, SlotName: slot, Kind: kind, Content: content,
		Layer: 1, Source: source, Version: 1, At: at,
	}
}

func TestProcessSkipsEmptyAndMissingWithoutBlocking(t *testing.T) {
	m := New([]string{"header", "footer"})
	statuses := m.ProcessAll([]simulator.Entry{
		sampleEntry("a", "header", simulator.KindUpsert, "", simulator.SourceImport, 1),
		sampleEntry("b", "ghost", simulator.KindMissing, "x", simulator.SourceImport, 2),
		sampleEntry("c", "footer", simulator.KindUpsert, "ok", simulator.SourceFeed, 3),
	})

	if statuses[0] != StatusSkipped || statuses[1] != StatusSkipped || statuses[2] != StatusApplied {
		t.Fatalf("unexpected statuses: %v", statuses)
	}
	snap := m.Snapshot()
	if len(snap.Skipped) != 2 {
		t.Fatalf("want 2 skipped, got %d", len(snap.Skipped))
	}
	reasons := map[string]string{}
	for _, s := range snap.Skipped {
		reasons[s.EntryID] = s.Reason
		if s.Source == "" {
			t.Fatalf("skipped item %s lost its source", s.EntryID)
		}
	}
	if reasons["a"] != ReasonEmptyContent || reasons["b"] != ReasonMissingSlot {
		t.Fatalf("unexpected reasons: %v", reasons)
	}
	if snap.Active["footer"].Content != "ok" {
		t.Fatal("rendering was blocked by earlier skipped entries")
	}
}

func TestDuplicateNameGoesToRepair(t *testing.T) {
	m := New([]string{"header"})
	m.Process(sampleEntry("a", "header", simulator.KindUpsert, "first", simulator.SourceFeed, 1))
	status := m.Process(sampleEntry("b", "header", simulator.KindUpsert, "second", simulator.SourceImport, 2))

	if status != StatusToRepair || len(m.Snapshot().ToRepair) != 1 {
		t.Fatalf("duplicate not parked: %s", status)
	}
	if m.Snapshot().Active["header"].EntryID != "a" {
		t.Fatal("original confirmation must stay active")
	}
	if !m.ResolveRepair("b") {
		t.Fatal("repair resolution failed")
	}
	if m.Snapshot().Active["header"].EntryID != "b" || len(m.Snapshot().ToRepair) != 0 {
		t.Fatal("repair did not promote the duplicate")
	}
}

func TestLateAndReplayKeepFinalConfirmation(t *testing.T) {
	m := New([]string{"header"})
	first := sampleEntry("a", "header", simulator.KindUpsert, "final", simulator.SourceFeed, 1)
	m.Process(first)

	sim := simulator.New(1, 100)
	late := sim.Replay(first)
	if status := m.Process(late); status != StatusReplayed {
		t.Fatalf("late entry status = %s", status)
	}
	replay := sampleEntry("r", "header", simulator.KindReplay, "stale", simulator.SourceReplay, 50)
	replay.ReplayOf = "a"
	if status := m.Process(replay); status != StatusReplayed {
		t.Fatalf("replay status = %s", status)
	}

	snap := m.Snapshot()
	if snap.Active["header"].EntryID != "a" || snap.Active["header"].Content != "final" {
		t.Fatalf("final confirmation was overwritten: %+v", snap.Active["header"])
	}
	replayed := 0
	for _, h := range snap.History {
		if h.Status == StatusReplayed {
			replayed++
			if h.Reason != ReasonLateResult {
				t.Fatalf("late result missing reason: %+v", h)
			}
		}
	}
	if replayed != 2 {
		t.Fatalf("want 2 history replayed items, got %d", replayed)
	}
}

func TestUnknownReplayIsSkipped(t *testing.T) {
	m := New([]string{"header"})
	replay := sampleEntry("r", "header", simulator.KindReplay, "x", simulator.SourceReplay, 1)
	replay.ReplayOf = "ghost"
	if status := m.Process(replay); status != StatusSkipped {
		t.Fatalf("status = %s", status)
	}
	if got := m.Snapshot().Skipped[0].Reason; got != ReasonNoOriginal {
		t.Fatalf("reason = %s", got)
	}
}

func TestBothViewsStaySynchronizedAndShowSkipped(t *testing.T) {
	m := New([]string{"header", "footer"})
	m.ProcessAll([]simulator.Entry{
		sampleEntry("a", "header", simulator.KindUpsert, "", simulator.SourceImport, 1),
		sampleEntry("b", "footer", simulator.KindUpsert, "ok", simulator.SourceFeed, 2),
	})
	snap := m.Snapshot()
	if len(snap.Views) != 2 {
		t.Fatalf("want 2 views, got %d", len(snap.Views))
	}
	for _, view := range snap.Views {
		if len(view.Skipped) != 1 {
			t.Fatalf("view %s cannot see skipped items", view.Name)
		}
		if view.Skipped[0].Reason == "" || view.Skipped[0].Source == "" {
			t.Fatalf("view %s lost reason/source", view.Name)
		}
		if view.Revision == 0 {
			t.Fatalf("view %s has no revision", view.Name)
		}
	}
	if snap.Views[0].Revision != snap.Views[1].Revision {
		t.Fatal("views are not synchronized")
	}
}

func TestRemoveClearsAnActiveConfirmation(t *testing.T) {
	m := New([]string{"header"})
	m.Process(sampleEntry("a", "header", simulator.KindUpsert, "x", simulator.SourceFeed, 1))
	status := m.Process(sampleEntry("r", "header", simulator.KindRemove, "x", simulator.SourceFeed, 2))
	if status != StatusRemoved {
		t.Fatalf("remove status = %s", status)
	}
	if _, ok := m.Snapshot().Active["header"]; ok {
		t.Fatal("remove did not clear the active decision")
	}
	// A fresh upsert after removal is applied rather than parked for repair.
	again := m.Process(sampleEntry("b", "header", simulator.KindUpsert, "new", simulator.SourceFeed, 3))
	if again != StatusApplied {
		t.Fatalf("re-upsert after remove status = %s", again)
	}
}
