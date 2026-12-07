package engine

import (
	"testing"

	"github.com/local/record-threeway-merge/internal/store"
)

func testSchema() store.Schema {
	return store.Schema{
		ObjectID: "invoice",
		Fields: []store.FieldDef{
			{Name: "title", Kind: store.KindScalar},
			{Name: "unit_price", Kind: store.KindScalar},
			{Name: "quantity", Kind: store.KindScalar},
			{Name: "discount", Kind: store.KindScalar},
			{Name: "amount", Kind: store.KindDerived, Formula: "product", DependsOn: []string{"unit_price", "quantity"}},
			{Name: "total", Kind: store.KindDerived, Formula: "sum", DependsOn: []string{"amount", "discount"}},
			{Name: "caption", Kind: store.KindDerived, Formula: "concat", DependsOn: []string{"title", "discount"}},
		},
	}
}

func newTestEngine(t *testing.T) *Engine {
	t.Helper()
	st, err := store.New("")
	if err != nil {
		t.Fatalf("store: %v", err)
	}
	eng := New(st)
	if err := eng.PutSchema(testSchema()); err != nil {
		t.Fatalf("schema: %v", err)
	}
	return eng
}

func seedRecord(t *testing.T, eng *Engine, fields ...store.RecordField) *store.Record {
	t.Helper()
	rec, err := eng.SaveRecord(SaveRecordInput{
		ObjectID:        "invoice",
		RecordID:        "inv-1",
		ExpectedVersion: 0,
		Fields:          fields,
	})
	if err != nil {
		t.Fatalf("seed record: %v", err)
	}
	return rec
}

func scalar(name string, v any) store.RecordField { return store.RecordField{Name: name, Value: v} }

func TestThreeWayClassification(t *testing.T) {
	eng := newTestEngine(t)
	seedRecord(t, eng,
		scalar("title", "base"),
		scalar("unit_price", 10.0),
		scalar("quantity", 2.0),
		scalar("discount", -1.0),
	)

	local := []store.RecordField{
		scalar("title", "local title"),
		scalar("unit_price", 20.0),
		scalar("quantity", 2.0),
		scalar("discount", -1.0),
	}
	remote := []store.RecordField{
		scalar("title", "remote title"),
		scalar("unit_price", 10.0),
		scalar("quantity", 5.0),
		scalar("discount", -1.0),
	}
	session, err := eng.StartMerge(StartMergeInput{
		ObjectID: "invoice", RecordID: "inv-1", RemoteLabel: "tab-2",
		Local: local, Remote: remote,
	})
	if err != nil {
		t.Fatalf("start merge: %v", err)
	}
	view := session.View()

	statuses := map[string]string{}
	var order []string
	for _, f := range view.Fields {
		statuses[f.Name] = f.Status
		order = append(order, f.Name)
	}
	// Stable field ordering follows the schema exactly.
	wantOrder := []string{"title", "unit_price", "quantity", "discount", "amount", "total", "caption"}
	if len(order) != len(wantOrder) {
		t.Fatalf("field count = %d, want %d", len(order), len(wantOrder))
	}
	for i := range wantOrder {
		if order[i] != wantOrder[i] {
			t.Fatalf("field order = %v, want %v", order, wantOrder)
		}
	}
	if statuses["title"] != StatusConflict {
		t.Fatalf("title status = %q, want conflict", statuses["title"])
	}
	if statuses["unit_price"] != StatusLocalOnly {
		t.Fatalf("unit_price status = %q, want local_only", statuses["unit_price"])
	}
	if statuses["quantity"] != StatusRemoteOnly {
		t.Fatalf("quantity status = %q, want remote_only", statuses["quantity"])
	}
	if statuses["discount"] != StatusUnchanged {
		t.Fatalf("discount status = %q, want unchanged", statuses["discount"])
	}
	if statuses["amount"] != StatusDerived || statuses["total"] != StatusDerived {
		t.Fatalf("derived statuses wrong: %v", statuses)
	}
	if view.Conflicts != 1 || view.Status != SessionOpen {
		t.Fatalf("conflicts=%d status=%q", view.Conflicts, view.Status)
	}
}

func TestIdenticalChangeCollapsesToSingleResult(t *testing.T) {
	eng := newTestEngine(t)
	seedRecord(t, eng, scalar("title", "base"), scalar("unit_price", 10.0), scalar("quantity", 2.0), scalar("discount", 0.0))

	edit := []store.RecordField{
		scalar("title", "same edit"),
		scalar("unit_price", 10.0),
		scalar("quantity", 2.0),
		scalar("discount", 0.0),
	}
	session, err := eng.StartMerge(StartMergeInput{
		ObjectID: "invoice", RecordID: "inv-1", Local: edit, Remote: edit,
	})
	if err != nil {
		t.Fatalf("start merge: %v", err)
	}
	view := session.View()
	for _, f := range view.Fields {
		if f.Status == StatusConflict {
			t.Fatalf("identical edits must not conflict: field %q", f.Name)
		}
	}
	title := view.Fields[0]
	if title.Status != StatusIdentical || title.Merged != "same edit" {
		t.Fatalf("title = %+v, want single identical_change result", title)
	}
	if view.Status != SessionResolved {
		t.Fatalf("status = %q, want resolved", view.Status)
	}
}

func TestDerivedFieldsRecomputeFromChosenDependency(t *testing.T) {
	eng := newTestEngine(t)
	seedRecord(t, eng, scalar("title", "t"), scalar("unit_price", 10.0), scalar("quantity", 2.0), scalar("discount", -1.0))

	local := []store.RecordField{scalar("title", "t"), scalar("unit_price", 20.0), scalar("quantity", 2.0), scalar("discount", -1.0)}
	remote := []store.RecordField{scalar("title", "t"), scalar("unit_price", 30.0), scalar("quantity", 5.0), scalar("discount", -1.0)}
	session, err := eng.StartMerge(StartMergeInput{ObjectID: "invoice", RecordID: "inv-1", Local: local, Remote: remote})
	if err != nil {
		t.Fatalf("start merge: %v", err)
	}
	if _, err := eng.ChooseField("invoice", session.ID, FieldChoiceInput{FieldName: "unit_price", Side: SideLocal}); err != nil {
		t.Fatalf("choose unit_price: %v", err)
	}
	merged := map[string]any{}
	for _, f := range session.Fields {
		merged[f.Name] = f.Merged
	}
	// local unit_price 20 * remote quantity 5 = 100; total 100 + (-1) = 99.
	if merged["amount"] != 100.0 {
		t.Fatalf("amount = %v, want 100", merged["amount"])
	}
	if merged["total"] != 99.0 {
		t.Fatalf("total = %v, want 99", merged["total"])
	}
	if merged["caption"] != "t-1" {
		t.Fatalf("caption = %v, want t-1", merged["caption"])
	}
}
