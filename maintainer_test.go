package offlineindex

import (
	"errors"
	"strings"
	"testing"
)

func TestDraftCompleteIsNotSynced(t *testing.T) {
	idx := NewIndex(NewStore())
	m := NewMaintainer("default", idx)
	m.Enqueue(Step{Kind: StepAdd, ID: "r1", Body: "draft record"})

	if err := m.Apply(); err != nil {
		t.Fatalf("apply: %v", err)
	}
	state, _, _ := m.State()
	if state != DraftComplete {
		t.Fatalf("state = %s, want complete", state)
	}
	if state == DraftSynced {
		t.Fatal("completed draft must not equal synced")
	}

	synced := false
	if err := m.Sync(func(target string) error { synced = true; return nil }); err != nil {
		t.Fatalf("sync: %v", err)
	}
	if !synced {
		t.Fatal("backend push not called")
	}
	state, _, _ = m.State()
	if state != DraftSynced {
		t.Fatalf("state = %s, want synced", state)
	}
}

func TestFailedStepBlocksSync(t *testing.T) {
	idx := NewIndex(NewStore())
	idx.RebuildFailPoint = func() error { return errors.New("boom") }
	m := NewMaintainer("default", idx)
	m.Enqueue(Step{Kind: StepAdd, ID: "r1", Body: "ok record"})
	m.Enqueue(Step{Kind: StepRebuild})
	m.Enqueue(Step{Kind: StepAdd, ID: "r2", Body: "never applied"})

	if err := m.Apply(); err == nil {
		t.Fatal("apply should fail on rebuild step")
	}
	state, failed, failErr := m.State()
	if state != DraftFailed || failed == nil || failed.Kind != StepRebuild {
		t.Fatalf("state=%s failed=%+v", state, failed)
	}
	if failErr == nil {
		t.Fatal("failure error not recorded")
	}
	if err := m.Sync(func(string) error { return nil }); err == nil {
		t.Fatal("sync must reject a failed draft")
	}
	// Remaining steps after the failed one are still queued.
	if len(m.steps) != 1 || m.steps[0].ID != "r2" {
		t.Fatalf("pending steps = %+v", m.steps)
	}
}

func TestSyncFailureKeepsDraftCompleteNotSynced(t *testing.T) {
	idx := NewIndex(NewStore())
	m := NewMaintainer("default", idx)
	m.Enqueue(Step{Kind: StepAdd, ID: "r1", Body: "record"})
	if err := m.Apply(); err != nil {
		t.Fatalf("apply: %v", err)
	}
	pushErr := errors.New("network down")
	if err := m.Sync(func(string) error { return pushErr }); !errors.Is(err, pushErr) {
		t.Fatalf("sync err = %v", err)
	}
	state, _, _ := m.State()
	if state != DraftComplete {
		t.Fatalf("state = %s, want complete (not synced)", state)
	}
}

func TestFilterOnlyAdjustsDisplayScope(t *testing.T) {
	idx := NewIndex(NewStore())
	idx.Add("a1", "red apple")
	idx.Add("b2", "green apple")

	before, _ := idx.Query("apple")
	shown := Filter(before, func(r Record) bool { return strings.HasPrefix(r.ID, "a") })
	if len(shown) != 1 || shown[0].ID != "a1" {
		t.Fatalf("filtered view = %+v", shown)
	}
	// The index itself is untouched by filtering.
	after, _ := idx.Query("apple")
	if len(after) != 2 {
		t.Fatalf("filter mutated index: %d records", len(after))
	}
	_, v1 := idx.Status()
	Filter(after, func(r Record) bool { return false })
	_, v2 := idx.Status()
	if v1 != v2 {
		t.Fatalf("filter bumped index version %d -> %d", v1, v2)
	}
}

func TestRapidTargetSwitching(t *testing.T) {
	reg := NewRegistry()
	idxA := NewIndex(NewStore())
	idxB := NewIndex(NewStore())
	mA := reg.GetOrCreate("docs", idxA)
	mB := reg.GetOrCreate("notes", idxB)

	mA.Enqueue(Step{Kind: StepAdd, ID: "d1", Body: "doc body"})
	// Rapidly switch targets; the other draft must be untouched.
	for i := 0; i < 50; i++ {
		if got, _ := reg.Get("notes"); got != mB {
			t.Fatal("target switch returned wrong maintainer")
		}
		if got, _ := reg.Get("docs"); got != mA {
			t.Fatal("target switch returned wrong maintainer")
		}
	}
	if len(mA.steps) != 1 {
		t.Fatal("switching targets disturbed docs draft")
	}
	if len(mB.steps) != 0 {
		t.Fatal("switching targets leaked steps into notes draft")
	}
}
