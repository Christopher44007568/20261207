package offlinepack

import (
	"context"
	"errors"
	"testing"
)

func TestCancelExportKeepsQueueAndReleasesTempResources(t *testing.T) {
	engine := newSeededEngine(t)
	ctx, cancel := context.WithCancel(context.Background())
	engine.Hooks.BeforeItem = func(itemID string) {
		if itemID == "qi-contract" {
			cancel()
		}
	}

	build, err := engine.CreateBuild()
	if err != nil {
		t.Fatalf("CreateBuild: %v", err)
	}
	_, err = engine.ProcessBuild(ctx, build.ID)
	if !errors.Is(err, ErrCanceled) {
		t.Fatalf("ProcessBuild error = %v, want ErrCanceled", err)
	}

	savedBuild, err := engine.GetBuild(build.ID)
	if err != nil {
		t.Fatalf("GetBuild: %v", err)
	}
	if savedBuild.Status != BuildCanceled {
		t.Fatalf("build status = %s, want canceled", savedBuild.Status)
	}
	if savedBuild.StagingRel != "" {
		t.Fatalf("canceled build still reports staging path %q", savedBuild.StagingRel)
	}
	entries, err := readDirNames(engine.MustResolve("tmp/builds"))
	if err != nil {
		t.Fatalf("read tmp/builds: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("temporary build directories remain: %v", entries)
	}

	state := engine.State()
	if len(state.Queue.Order) != 6 || len(state.Queue.Items) != 6 {
		t.Fatalf("queue checklist was not preserved: order=%v items=%d", state.Queue.Order, len(state.Queue.Items))
	}
	for _, id := range state.Queue.Order {
		if state.Queue.Items[id] == nil {
			t.Fatalf("queue item %s missing after cancel", id)
		}
	}
	var canceledRecord bool
	for _, record := range state.Records {
		if record.BuildID == build.ID && !record.OK && record.Reason == RecordExport {
			canceledRecord = true
		}
	}
	if !canceledRecord {
		t.Fatal("canceled export validation/audit record missing")
	}
	if entries, err := readDirNames(engine.MustResolve("exports")); err != nil {
		t.Fatalf("read exports: %v", err)
	} else if len(entries) != 0 {
		t.Fatalf("canceled export must not leave final archive: %v", entries)
	}

	// The queue can be processed again after cancellation.
	engine.Hooks = Hooks{}
	result, err := engine.Export(context.Background())
	if err != nil {
		t.Fatalf("Export after cancel: %v", err)
	}
	if result.ReferenceCount != 4 {
		t.Fatalf("retry after cancel reference count = %d, want 4 unique references", result.ReferenceCount)
	}
}
