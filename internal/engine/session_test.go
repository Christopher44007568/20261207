package engine

import (
	"errors"
	"testing"

	"github.com/local/record-threeway-merge/internal/store"
)

func conflictingSession(t *testing.T, eng *Engine) *Session {
	t.Helper()
	seedRecord(t, eng, scalar("title", "base"), scalar("unit_price", 10.0), scalar("quantity", 2.0), scalar("discount", 0.0))
	local := []store.RecordField{scalar("title", "local"), scalar("unit_price", 10.0), scalar("quantity", 2.0), scalar("discount", 0.0)}
	remote := []store.RecordField{scalar("title", "remote"), scalar("unit_price", 10.0), scalar("quantity", 2.0), scalar("discount", 0.0)}
	session, err := eng.StartMerge(StartMergeInput{ObjectID: "invoice", RecordID: "inv-1", Local: local, Remote: remote})
	if err != nil {
		t.Fatalf("start merge: %v", err)
	}
	return session
}

func TestCommitRefusedWhileConflictRemainsAndRecordUntouched(t *testing.T) {
	eng := newTestEngine(t)
	session := conflictingSession(t, eng)

	_, err := eng.Commit("invoice", session.ID)
	if !errors.Is(err, ErrUnresolved) {
		t.Fatalf("commit err = %v, want ErrUnresolved", err)
	}
	rec, _ := eng.GetRecord("invoice", "inv-1")
	if len(rec.Versions) != 1 {
		t.Fatalf("record versions = %d, want 1 (no partial write)", len(rec.Versions))
	}
	if got := valueOf(rec.Current().Fields, "title"); got != "base" {
		t.Fatalf("title = %v, want base", got)
	}

	if _, err := eng.ChooseField("invoice", session.ID, FieldChoiceInput{FieldName: "title", Side: SideLocal}); err != nil {
		t.Fatalf("choose: %v", err)
	}
	committed, err := eng.Commit("invoice", session.ID)
	if err != nil {
		t.Fatalf("commit after resolution: %v", err)
	}
	if committed.Status != SessionCommitted {
		t.Fatalf("status = %q, want committed", committed.Status)
	}
	rec, _ = eng.GetRecord("invoice", "inv-1")
	if len(rec.Versions) != 2 || valueOf(rec.Current().Fields, "title") != "local" {
		t.Fatalf("record not written atomically: %+v", rec.Versions)
	}
}

func TestUndoRestoresThreeWayValuesAndChoices(t *testing.T) {
	eng := newTestEngine(t)
	session := conflictingSession(t, eng)

	if _, err := eng.ChooseField("invoice", session.ID, FieldChoiceInput{FieldName: "title", Side: SideLocal}); err != nil {
		t.Fatalf("choose local: %v", err)
	}
	field := session.field("title")
	if field.Merged != "local" || field.Choice != SideLocal {
		t.Fatalf("choice not applied: %+v", field)
	}
	restored, err := eng.Undo("invoice", session.ID)
	if err != nil {
		t.Fatalf("undo: %v", err)
	}
	field = restored.field("title")
	if field.Merged != "base" || field.Choice != "" || restored.View().CanUndo {
		t.Fatalf("undo did not restore three-way original and cleared choice: %+v", field)
	}
	if restored.Conflicts() != 1 {
		t.Fatalf("conflicts after undo = %d, want 1", restored.Conflicts())
	}
	if _, err := eng.Undo("invoice", session.ID); !errors.Is(err, ErrValidation) {
		t.Fatalf("second undo err = %v, want validation error", err)
	}
}

func TestRetryBindsNewTaskToCurrentVersion(t *testing.T) {
	eng := newTestEngine(t)
	session := conflictingSession(t, eng)

	// Record advances out from under the open session.
	if _, err := eng.SaveRecord(SaveRecordInput{
		ObjectID: "invoice", RecordID: "inv-1", ExpectedVersion: 1,
		Fields: []store.RecordField{scalar("title", "advanced"), scalar("unit_price", 10.0), scalar("quantity", 2.0), scalar("discount", 0.0)},
	}); err != nil {
		t.Fatalf("advance record: %v", err)
	}

	// Stale session can no longer commit.
	if _, err := eng.ChooseField("invoice", session.ID, FieldChoiceInput{FieldName: "title", Side: SideLocal}); err != nil {
		t.Fatalf("choose: %v", err)
	}
	if _, err := eng.Commit("invoice", session.ID); !errors.Is(err, ErrSessionStale) {
		t.Fatalf("commit err = %v, want stale", err)
	}

	local := []store.RecordField{scalar("title", "advanced"), scalar("unit_price", 10.0), scalar("quantity", 2.0), scalar("discount", 0.0)}
	remote := []store.RecordField{scalar("title", "advanced"), scalar("unit_price", 12.0), scalar("quantity", 2.0), scalar("discount", 0.0)}
	fresh, err := eng.RetryMerge(session.ID, RetryMergeInput{Local: local, Remote: remote})
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	if fresh.ID == session.ID || fresh.BaseVersion != 2 || len(fresh.UndoStack) != 0 {
		t.Fatalf("retry session not fresh: %+v", fresh.View())
	}
	if session.Status != SessionSuperseded {
		t.Fatalf("old session status = %q, want superseded", session.Status)
	}
	if fresh.View().Conflicts != 0 {
		t.Fatalf("retry should have no conflicts, got %d", fresh.View().Conflicts)
	}
	if _, err := eng.Commit("invoice", fresh.ID); err != nil {
		t.Fatalf("commit retry: %v", err)
	}
}

func TestCrossObjectSessionsNeverShareStaging(t *testing.T) {
	eng := newTestEngine(t)
	other := store.Schema{
		ObjectID: "customer",
		Fields:   []store.FieldDef{{Name: "name", Kind: store.KindScalar}},
	}
	if err := eng.PutSchema(other); err != nil {
		t.Fatalf("second schema: %v", err)
	}
	if _, err := eng.SaveRecord(SaveRecordInput{
		ObjectID: "customer", RecordID: "cust-1", ExpectedVersion: 0,
		Fields: []store.RecordField{scalar("name", "alice")},
	}); err != nil {
		t.Fatalf("seed customer: %v", err)
	}
	invoiceSession := conflictingSession(t, eng)

	// Reaching the invoice session through the customer object must fail.
	if _, err := eng.GetSession("customer", invoiceSession.ID); !errors.Is(err, ErrConflict) {
		t.Fatalf("cross-object get err = %v, want conflict", err)
	}
	customerLocal := []store.RecordField{scalar("name", "bob")}
	customerSession, err := eng.StartMerge(StartMergeInput{
		ObjectID: "customer", RecordID: "cust-1", Local: customerLocal, Remote: customerLocal,
	})
	if err != nil {
		t.Fatalf("customer merge: %v", err)
	}
	for _, s := range eng.ListSessions("customer") {
		if s.ObjectID != "customer" {
			t.Fatalf("customer listing leaked object %q", s.ObjectID)
		}
	}
	if _, err := eng.ChooseField("customer", customerSession.ID, FieldChoiceInput{FieldName: "title", Side: SideLocal}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-object field choice err = %v, want not found", err)
	}
	if got := invoiceSession.field("title").Merged; got != "base" {
		t.Fatalf("invoice staging leaked: merged title = %v", got)
	}
}

func TestVersionMismatchRejectsWrite(t *testing.T) {
	eng := newTestEngine(t)
	seedRecord(t, eng, scalar("title", "v1"), scalar("unit_price", 1.0), scalar("quantity", 1.0), scalar("discount", 0.0))
	_, err := eng.SaveRecord(SaveRecordInput{
		ObjectID: "invoice", RecordID: "inv-1", ExpectedVersion: 2,
		Fields: []store.RecordField{scalar("title", "v2"), scalar("unit_price", 1.0), scalar("quantity", 1.0), scalar("discount", 0.0)},
	})
	if !errors.Is(err, ErrVersionMismatch) {
		t.Fatalf("err = %v, want version mismatch", err)
	}
}
