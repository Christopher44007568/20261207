package simulator

import (
	"strings"
	"testing"
	"time"
)

func TestStartValidatesInput(t *testing.T) {
	store := NewStore()
	_, err := store.Start(StartRequest{PageID: "", Capability: "clipboard", Outcome: OutcomeGranted})
	if err == nil || !strings.Contains(err.Error(), "pageId") {
		t.Fatalf("expected pageId validation error, got %v", err)
	}

	_, err = store.Start(StartRequest{PageID: "page_1", Capability: "camera", Outcome: OutcomeGranted})
	if err == nil || !strings.Contains(err.Error(), "capability") {
		t.Fatalf("expected capability validation error, got %v", err)
	}

	_, err = store.Start(StartRequest{PageID: "page_1", Capability: "clipboard", Outcome: "later"})
	if err == nil || !strings.Contains(err.Error(), "outcome") {
		t.Fatalf("expected outcome validation error, got %v", err)
	}
}

func TestTimeoutKeepsPendingUndoableAndEmitsBranches(t *testing.T) {
	store := NewStore()
	base := time.Date(2026, 12, 7, 5, 0, 0, 0, time.UTC)
	store.now = func() time.Time { return base }
	started, err := store.Start(StartRequest{
		PageID:     "page_current",
		PageURL:    "http://localhost/",
		Capability: "orientation",
		Outcome:    OutcomeTimeout,
		DelayMS:    500,
	})
	if err != nil {
		t.Fatal(err)
	}
	if started.Completed || started.Status != "pending" {
		t.Fatalf("new simulation should be pending, got %#v", started)
	}

	store.now = func() time.Time { return base.Add(2 * time.Second) }
	sim, ok := store.Get(started.ID)
	if !ok {
		t.Fatal("simulation not found")
	}
	if !sim.Completed || !sim.TimedOut || sim.Status != "pending" || !sim.Undoable {
		t.Fatalf("timeout should remain pending and undoable: %#v", sim)
	}
	if len(sim.FailureBranches) != 5 {
		t.Fatalf("expected five failure branch candidates, got %d", len(sim.FailureBranches))
	}
	if sim.FailureBranches[1].Code != "identity_changed" {
		t.Fatalf("expected identity branch, got %#v", sim.FailureBranches)
	}
}

func TestTerminalOutcomeMapsToGuideStatus(t *testing.T) {
	store := NewStore()
	base := time.Date(2026, 12, 7, 5, 0, 0, 0, time.UTC)
	store.now = func() time.Time { return base }
	started, err := store.Start(StartRequest{
		PageID:     "page_current",
		Capability: "notifications",
		Outcome:    OutcomeDenied,
		DelayMS:    100,
	})
	if err != nil {
		t.Fatal(err)
	}
	store.now = func() time.Time { return base.Add(time.Second) }
	sim, _ := store.Get(started.ID)
	if sim.Status != "denied" || sim.Undoable || sim.TimedOut {
		t.Fatalf("denied outcome mapped incorrectly: %#v", sim)
	}
}

func TestCancelBeforeSettlement(t *testing.T) {
	store := NewStore()
	started, err := store.Start(StartRequest{
		PageID:     "page_current",
		Capability: "fullscreen",
		Outcome:    OutcomeGranted,
		DelayMS:    5000,
	})
	if err != nil {
		t.Fatal(err)
	}
	canceled, ok := store.Cancel(started.ID)
	if !ok {
		t.Fatal("cancel returned not found")
	}
	if !canceled.Completed || canceled.Undoable || canceled.Reason != "申请已撤销" {
		t.Fatalf("cancel result is incorrect: %#v", canceled)
	}
}
