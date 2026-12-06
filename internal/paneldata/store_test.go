package paneldata

import (
	"errors"
	"testing"
)

func scopeFor(breakpoint string) Scope {
	return Scope{Device: "desktop", TaskMode: "review", Breakpoint: breakpoint}
}

func TestLayoutStoreIsolatesBreakpointsAndDevices(t *testing.T) {
	store := NewLayoutStore()
	compact := scopeFor("compact")
	medium := scopeFor("medium")
	phone := Scope{Device: "phone", TaskMode: "review", Breakpoint: "compact"}

	compactDraft := DefaultLayout(compact, "all")
	compactDraft.Panels["canvas"] = PanelState{ID: "canvas", Size: 777, Scroll: 91}
	if _, err := store.Save(compact, 0, compactDraft); err != nil {
		t.Fatal(err)
	}
	mediumDraft := DefaultLayout(medium, "all")
	mediumDraft.Panels["canvas"] = PanelState{ID: "canvas", Size: 444, Scroll: 15}
	if _, err := store.Save(medium, 0, mediumDraft); err != nil {
		t.Fatal(err)
	}
	phoneDraft := DefaultLayout(phone, "all")
	phoneDraft.Panels["canvas"] = PanelState{ID: "canvas", Size: 300}
	if _, err := store.Save(phone, 0, phoneDraft); err != nil {
		t.Fatal(err)
	}

	got := store.Get(compact, "all")
	if got.Layout.Panels["canvas"].Size != 777 || got.Layout.Panels["canvas"].Scroll != 91 {
		t.Fatalf("compact changed: %+v", got.Layout.Panels["canvas"])
	}
	if got := store.Get(medium, "all"); got.Layout.Panels["canvas"].Size != 444 {
		t.Fatalf("medium changed: %+v", got.Layout.Panels["canvas"])
	}
	if got := store.Get(phone, "all"); got.Layout.Panels["canvas"].Size != 300 {
		t.Fatalf("phone changed: %+v", got.Layout.Panels["canvas"])
	}
}

func TestLayoutStoreReturnsConflictWithBothVersions(t *testing.T) {
	store := NewLayoutStore()
	scope := scopeFor("wide")
	firstDraft := DefaultLayout(scope, "all")
	firstDraft.Panels["inspector"] = PanelState{ID: "inspector", Size: 400}
	first, err := store.Save(scope, 0, firstDraft)
	if err != nil {
		t.Fatal(err)
	}

	attempted := CloneLayout(first.Layout)
	attempted.Panels["inspector"] = PanelState{ID: "inspector", Size: 520}
	_, err = store.Save(scope, 0, attempted)
	var conflict *ConflictError
	if !errors.As(err, &conflict) {
		t.Fatalf("expected conflict, got %v", err)
	}
	if conflict.Current.Revision != first.Revision {
		t.Fatalf("current revision = %d, want %d", conflict.Current.Revision, first.Revision)
	}
	if conflict.Current.Layout.Panels["inspector"].Size == conflict.Attempted.Panels["inspector"].Size {
		t.Fatalf("both layout versions collapsed into one: %+v", conflict)
	}
	if got := store.Get(scope, "all"); got.Revision != first.Revision {
		t.Fatalf("failed save changed stored revision: %d", got.Revision)
	}
}

func TestSessionReopenDoesNotAbsorbLateAttempt(t *testing.T) {
	store := NewSessionStore()
	session, err := store.Open(OpenSessionInput{Scope: scopeFor("wide"), Filter: "all"})
	if err != nil {
		t.Fatal(err)
	}
	oldAttempt := session.Attempt.ID
	if result, err := store.Ingest(session.ID, IngestInput{AttemptID: oldAttempt, DataID: "fresh-1"}); err != nil || !result.Accepted {
		t.Fatalf("current ingest: %+v, %v", result, err)
	}
	failed, err := store.Fail(session.ID, oldAttempt, "apply-layout")
	if err != nil {
		t.Fatal(err)
	}
	if failed.Status != "failed" || failed.FailedStep != "apply-layout" {
		t.Fatalf("failure not recorded: %+v", failed)
	}

	failedLate, err := store.Ingest(session.ID, IngestInput{AttemptID: oldAttempt, DataID: "late-1"})
	if err != nil || failedLate.Accepted {
		t.Fatalf("late ingest during failure accepted: %+v, %v", failedLate, err)
	}
	reopened, err := store.Reopen(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if reopened.Attempt.ID == oldAttempt || reopened.Attempt.Epoch != 2 {
		t.Fatalf("attempt generation not advanced: %+v", reopened.Attempt)
	}
	if len(reopened.Accepted) != 0 {
		t.Fatalf("old accepted rows leaked into reopened attempt: %+v", reopened.Accepted)
	}

	oldLate, err := store.Ingest(session.ID, IngestInput{AttemptID: oldAttempt, DataID: "late-2"})
	if err != nil || oldLate.Accepted {
		t.Fatalf("late old attempt accepted after reopen: %+v, %v", oldLate, err)
	}
	if oldLate.Session.Rejected < 2 {
		t.Fatalf("late audit not retained: %+v", oldLate.Session)
	}
	fresh, err := store.Ingest(session.ID, IngestInput{AttemptID: reopened.Attempt.ID, DataID: "fresh-2"})
	if err != nil || !fresh.Accepted {
		t.Fatalf("new attempt rejected: %+v, %v", fresh, err)
	}
	if len(fresh.Session.Accepted) != 1 || fresh.Session.Accepted[0] != "fresh-2" {
		t.Fatalf("reopened bucket = %+v", fresh.Session.Accepted)
	}
	if fresh.Session.Accepted == nil {
		t.Fatal("accepted bucket should serialize as an array, not null")
	}
}

func TestNormalizeLayoutRejectsOverlappingInvalidSizes(t *testing.T) {
	scope := scopeFor("compact")
	draft := DefaultLayout(scope, "all")
	draft.Panels["canvas"] = PanelState{ID: "canvas", Size: 10}
	if _, err := NormalizeLayout(scope, draft); !errors.Is(err, ErrInvalidScope) {
		t.Fatalf("tiny panel accepted: %v", err)
	}
}
