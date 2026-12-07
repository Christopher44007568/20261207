package offlinepack

import (
	"context"
	"os"
	"reflect"
	"testing"
)

func TestAttachmentFailureIsolatedAndResumeFromFailedItem(t *testing.T) {
	engine := newSeededEngine(t)
	var attempted []string
	engine.Hooks.BeforeItem = func(itemID string) {
		attempted = append(attempted, itemID)
	}

	build, err := engine.CreateBuild()
	if err != nil {
		t.Fatalf("CreateBuild: %v", err)
	}
	build, err = engine.ProcessBuild(context.Background(), build.ID)
	if err != nil {
		t.Fatalf("ProcessBuild: %v", err)
	}
	if build.Status != BuildPartial {
		t.Fatalf("build status = %s, want %s", build.Status, BuildPartial)
	}
	wantProcessed := []string{"qi-request", "qi-contract", "qi-id"}
	if !reflect.DeepEqual(build.Processed, wantProcessed) {
		t.Fatalf("processed = %v, want %v", build.Processed, wantProcessed)
	}
	if build.Failed["qi-evidence"] == "" {
		t.Fatalf("qi-evidence should be failed: %+v", build.Failed)
	}
	if build.Skipped["qi-pending"] == "" || build.Skipped["qi-expired"] == "" {
		t.Fatalf("unconfirmed/expired items should be skipped: %+v %+v", build.Skipped, build.Failed)
	}

	evidence := findVersion(engine.State().Versions["att-evidence"], 1)
	if evidence == nil {
		t.Fatal("missing att-evidence v1 metadata")
	}
	evidencePath := engine.MustResolve(evidence.Path)
	assertFileMissing(t, evidencePath)
	if err := writeBytesAtomic(evidencePath, []byte("evidence-bytes-that-will-be-removed-to-simulate-read-failure"), 0o644); err != nil {
		t.Fatalf("restore evidence file: %v", err)
	}

	attempted = nil
	resumed, err := engine.ResumeBuild(context.Background(), build.ID)
	if err != nil {
		t.Fatalf("ResumeBuild: %v", err)
	}
	if len(attempted) == 0 || attempted[0] != "qi-evidence" {
		t.Fatalf("resume attempts = %v, want first unfinished item qi-evidence", attempted)
	}
	for _, id := range attempted {
		if id == "qi-request" || id == "qi-contract" || id == "qi-id" {
			t.Fatalf("already completed item %s was processed again during resume", id)
		}
	}
	if !containsString(resumed.Processed, "qi-evidence") {
		t.Fatalf("evidence was not processed after restore: %v", resumed.Processed)
	}

	result, err := engine.FinalizeBuild(build.ID)
	if err != nil {
		t.Fatalf("FinalizeBuild: %v", err)
	}
	manifest := readZipManifest(t, buildArtifactAbs(t, engine, result.ArtifactPath))
	gotItems := map[string]bool{}
	for _, item := range manifest.Items {
		gotItems[item.QueueItemID] = true
	}
	for _, want := range []string{"qi-request", "qi-contract", "qi-id", "qi-evidence"} {
		if !gotItems[want] {
			t.Fatalf("final package missing %s; items=%v", want, gotItems)
		}
	}
	for _, excluded := range []string{"qi-pending", "qi-expired"} {
		if gotItems[excluded] {
			t.Fatalf("excluded item %s entered completion package", excluded)
		}
	}
	for _, key := range []string{"att-evidence@v1", "att-contract@v1"} {
		var count int
		for _, ref := range manifest.References {
			if ref.Key == key {
				count++
			}
		}
		if count != 1 {
			t.Fatalf("reference %s count = %d, want exactly one", key, count)
		}
	}

	state := engine.State()
	for _, id := range wantProcessed {
		if item := state.Queue.Items[id]; item.Status != ItemCompleted {
			t.Fatalf("item %s status = %s, want completed", id, item.Status)
		}
	}
	if item := state.Queue.Items["qi-evidence"]; item.Status != ItemCompleted {
		t.Fatalf("recovered qi-evidence status = %s, want completed", item.Status)
	}
	if item := state.Queue.Items["qi-pending"]; item.Status != ItemBlocked {
		t.Fatalf("qi-pending status = %s, want blocked", item.Status)
	}
	if entries, err := readDirNames(engine.MustResolve("tmp/builds")); err != nil || len(entries) != 0 {
		t.Fatalf("staging resources not released: entries=%v err=%v", entries, err)
	}
}

func readDirNames(path string) ([]string, error) {
	entries, err := os.ReadDir(path)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return names, nil
}
