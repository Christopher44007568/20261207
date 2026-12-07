package offlinepack

import (
	"reflect"
	"testing"
)

func TestMaterialReplacementRevalidatesOnlyDependentsAndKeepsVersionRefs(t *testing.T) {
	engine := newSeededEngine(t)
	beforeRecords := engine.Records()
	unrelatedLatest := latestRecordID("ins-id", beforeRecords)
	requestLatest := latestRecordID("ins-request", beforeRecords)
	contractLatest := latestRecordID("ins-contract", beforeRecords)
	if unrelatedLatest == "" || requestLatest == "" || contractLatest == "" {
		t.Fatal("seed validation records missing")
	}

	version, affected, records, err := engine.ReplaceMaterial("att-contract", ReplaceMaterialInput{
		Content:   []byte("%PDF-1.4\nreplaced contract v2 content\n"),
		FileName:  "contract-v2.pdf",
		MIMEType:  "application/pdf",
		Confirmed: true,
	})
	if err != nil {
		t.Fatalf("ReplaceMaterial: %v", err)
	}
	if version.Version != 2 {
		t.Fatalf("new version = %d, want 2", version.Version)
	}
	wantAffected := []string{"ins-contract", "ins-request"}
	if !reflect.DeepEqual(affected, wantAffected) {
		t.Fatalf("affected instructions = %v, want %v", affected, wantAffected)
	}
	if len(records) != 2 {
		t.Fatalf("revalidation records = %d, want 2", len(records))
	}
	for _, record := range records {
		if !record.OK || record.Reason != RecordMaterialReplace {
			t.Fatalf("unexpected replacement record: %+v", record)
		}
		if record.MaterialID != "att-contract" || record.Version != 2 {
			t.Fatalf("replacement record metadata wrong: %+v", record)
		}
	}

	state := engine.State()
	refs := state.Instructions["ins-request"].References
	for _, ref := range refs {
		if ref.MaterialID == "att-contract" && ref.Version != 1 {
			t.Fatalf("version reference was rewritten by replacement: %+v", ref)
		}
	}
	assertFileExists(t, engine.MustResolve("materials/att-contract/v1.pdf"))
	assertFileExists(t, engine.MustResolve(version.Path))
	if state.Materials["att-contract"].CurrentVersion != 2 {
		t.Fatal("logical material current version was not advanced")
	}
	if state.Versions["att-contract"][0].State != VersionSuperseded {
		t.Fatalf("old version state = %s, want superseded", state.Versions["att-contract"][0].State)
	}

	afterRecords := engine.Records()
	if len(afterRecords) != len(beforeRecords)+2 {
		t.Fatalf("records total = %d, want %d", len(afterRecords), len(beforeRecords)+2)
	}
	if got := latestRecordID("ins-id", afterRecords); got != unrelatedLatest {
		t.Fatalf("unrelated instruction ins-id was revalidated: %s != %s", got, unrelatedLatest)
	}
	if got := latestRecordID("ins-request", afterRecords); got == requestLatest {
		t.Fatal("dependent ins-request did not get a new validation record")
	}
	if got := latestRecordID("ins-contract", afterRecords); got == contractLatest {
		t.Fatal("dependent ins-contract did not get a new validation record")
	}

	reloaded, err := NewEngine(engine.Root)
	if err != nil {
		t.Fatalf("reload engine: %v", err)
	}
	reloadedState := reloaded.State()
	if len(reloadedState.Records) != len(afterRecords) {
		t.Fatalf("records not persisted: %d != %d", len(reloadedState.Records), len(afterRecords))
	}
	if !reflect.DeepEqual(reloadedState.Queue.Order, state.Queue.Order) {
		t.Fatal("queue order not persisted")
	}
	if reloadedState.Instructions["ins-request"].References[0].Version != 1 {
		t.Fatal("persisted version reference changed after reload")
	}
}
