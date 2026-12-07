package cachepreview

import (
	"errors"
	"reflect"
	"testing"
	"time"
)

func sampleRecords() []IndexRecord {
	return []IndexRecord{
		{ID: "doc-1", Kind: KindDocument, SizeBytes: 1000, OfflineFeature: "文档"},
		{ID: "thumb-1", Kind: KindThumbnail, SizeBytes: 100, OfflineFeature: "缩略图"},
		{ID: "log-1", Kind: KindLog, SizeBytes: 50, OfflineFeature: "日志"},
		{ID: "draft-1", Kind: KindDraft, SizeBytes: 25, OfflineFeature: "草稿"},
		{ID: "inuse-1", Kind: KindDocument, SizeBytes: 300, UsedBy: []string{"reader"}, OfflineFeature: "使用中文档"},
		{ID: "shared-1", Kind: KindThumbnail, SizeBytes: 70, SharedWith: []string{"a", "b"}, OfflineFeature: "共享缩略图"},
	}
}

func TestBuildPreviewClassifiesByKindAndRebuildCost(t *testing.T) {
	now := time.Date(2026, 12, 7, 2, 0, 0, 0, time.UTC)
	preview := BuildPreview(sampleRecords(), "pv-test", now, false)

	if preview.SchemaVersion != CurrentSchemaVersion || preview.Status != PreviewReady {
		t.Fatalf("unexpected preview header: %+v", preview)
	}
	if len(preview.Categories) != 4 {
		t.Fatalf("categories = %d, want 4", len(preview.Categories))
	}
	want := []CategorySummary{
		{Kind: KindDocument, RebuildCost: CostHigh, Count: 2, SizeBytes: 1300, OfflineImpact: []string{"文档", "使用中文档"}},
		{Kind: KindThumbnail, RebuildCost: CostMedium, Count: 2, SizeBytes: 170, OfflineImpact: []string{"共享缩略图", "缩略图"}},
		{Kind: KindLog, RebuildCost: CostLow, Count: 1, SizeBytes: 50, OfflineImpact: []string{"日志"}},
		{Kind: KindDraft, RebuildCost: CostLow, Count: 1, SizeBytes: 25, OfflineImpact: []string{"草稿"}},
	}
	for i := range want {
		if !reflect.DeepEqual(preview.Categories[i], want[i]) {
			t.Errorf("category %d = %+v, want %+v", i, preview.Categories[i], want[i])
		}
	}
	statusByID := map[string]EntryStatus{}
	for _, entry := range preview.Entries {
		statusByID[entry.ID] = entry.Status
		if entry.RebuildCost == "" {
			t.Errorf("entry %s missing rebuild cost", entry.ID)
		}
	}
	if statusByID["inuse-1"] != StatusInUse || statusByID["shared-1"] != StatusSharedKept {
		t.Fatalf("blocking statuses = %+v", statusByID)
	}
}

func TestApplySelectionBlocksInUseAndSharedObjects(t *testing.T) {
	preview := BuildPreview(sampleRecords(), "pv-select", time.Now(), false)
	preview = ApplySelection(preview, []string{"draft-1", "inuse-1", "shared-1", "doc-1"})

	if got := preview.Selection; len(got) != 2 || got[0] != "doc-1" || got[1] != "draft-1" {
		t.Fatalf("selection = %v, want [doc-1 draft-1]", got)
	}
	summary := preview.SelectionSummary
	if summary.SelectedCount != 2 || summary.ReclaimableBytes != 1025 {
		t.Fatalf("summary = %+v", summary)
	}
	if len(summary.BlockedIDs) != 2 || summary.BlockedIDs[0] != "inuse-1" || summary.BlockedIDs[1] != "shared-1" {
		t.Fatalf("blocked = %v", summary.BlockedIDs)
	}
	if len(summary.AffectedFeatures) != 2 || summary.AffectedFeatures[0] != "文档" || summary.AffectedFeatures[1] != "草稿" {
		t.Fatalf("features = %v", summary.AffectedFeatures)
	}
}

func TestSharedObjectSelectionRemovesOnlyUnusedCopy(t *testing.T) {
	store := NewStore()
	record := IndexRecord{
		ID: "team-manual", Kind: KindDocument, SizeBytes: 1_250_000,
		SharedWith:     []string{"reader-a", "reader-b"},
		OfflineFeature: "团队共享手册",
		Copies: []CopyRecord{
			{ID: "used-copy", SizeBytes: 800_000, UsedBy: []string{"reader-a"}},
			{ID: "free-copy", SizeBytes: 450_000},
		},
	}
	store.Upsert(record)
	preview := BuildPreview(store.ActiveRecords(), "pv-shared-copy", time.Now(), false)
	if preview.Entries[0].Status != StatusSharedCopy {
		t.Fatalf("shared entry status = %s, want %s", preview.Entries[0].Status, StatusSharedCopy)
	}
	preview = ApplySelection(preview, []string{"team-manual"})
	summary := preview.SelectionSummary
	if summary.ReclaimableBytes != 450_000 {
		t.Fatalf("reclaimable = %d, want 450000", summary.ReclaimableBytes)
	}
	if len(summary.RemovableCopyIDs) != 1 || summary.RemovableCopyIDs[0] != "free-copy" {
		t.Fatalf("removable copies = %v", summary.RemovableCopyIDs)
	}

	report := ExecuteCleanup(store, preview)
	if report.Status != PreviewSucceeded || report.Reclaimed != 450_000 {
		t.Fatalf("report = %+v", report)
	}
	if len(report.RemovedIDs) != 1 || report.RemovedIDs[0] != "free-copy" {
		t.Fatalf("removed = %v", report.RemovedIDs)
	}
	records := store.ActiveRecords()
	if len(records) != 1 || len(records[0].Copies) != 1 || records[0].Copies[0].ID != "used-copy" {
		t.Fatalf("store after partial shared cleanup = %+v", records)
	}
}

func TestExecuteFailureRestoresIndexAndReport(t *testing.T) {
	store := NewStore()
	store.Upsert(IndexRecord{ID: "doc-1", Kind: KindDocument, SizeBytes: 1000, OfflineFeature: "文档"})
	store.Upsert(IndexRecord{ID: "log-1", Kind: KindLog, SizeBytes: 50, OfflineFeature: "日志"})
	store.SetDeleteHook(func(id string) error {
		if id == "log-1" {
			return errors.New("disk write failed")
		}
		return nil
	})
	preview := BuildPreview(store.ActiveRecords(), "pv-fail", time.Now(), false)
	preview = ApplySelection(preview, []string{"doc-1", "log-1"})

	report := ExecuteCleanup(store, preview)
	if report.Status != PreviewRolledBack || !report.RolledBack || report.Failure == nil {
		t.Fatalf("report = %+v", report)
	}
	if report.Failure.FailedEntryID != "log-1" || !report.Failure.IndexRestored {
		t.Fatalf("failure = %+v", report.Failure)
	}
	if report.Reclaimed != 0 || len(report.RemovedIDs) != 0 || len(report.KeptIDs) != 2 {
		t.Fatalf("rollback report must not claim partial success: %+v", report)
	}
	if store.DeletedCount() != 0 || len(store.ActiveRecords()) != 2 {
		t.Fatal("original cache index must be restored")
	}
}

func TestImportLegacyRecomputesSameStateAsLivePreview(t *testing.T) {
	now := time.Date(2026, 12, 7, 2, 0, 0, 0, time.UTC)
	raw := []byte(`{
		"schemaVersion": 1,
		"previewId": "pv-legacy",
		"items": [
			{"id":"doc-1","type":"document","bytes":1000,"offlineFeature":"离线阅读"},
			{"id":"shared-1","type":"thumbnail","bytes":70,"sharedRefs":["gallery","doc-list"],"offlineFeature":"缩略图浏览"},
			{"id":"inuse-1","type":"document","bytes":300,"activeRefs":["reader"],"offlineFeature":"离线阅读"}
		],
		"checked": ["doc-1", "inuse-1"]
	}`)
	imported, err := ImportLegacy(raw, now)
	if err != nil {
		t.Fatal(err)
	}

	store := NewStore()
	store.Upsert(IndexRecord{ID: "doc-1", Kind: KindDocument, SizeBytes: 1000, OfflineFeature: "离线阅读"})
	store.Upsert(IndexRecord{ID: "shared-1", Kind: KindThumbnail, SizeBytes: 70, SharedWith: []string{"gallery", "doc-list"}, OfflineFeature: "缩略图浏览"})
	store.Upsert(IndexRecord{ID: "inuse-1", Kind: KindDocument, SizeBytes: 300, UsedBy: []string{"reader"}, OfflineFeature: "离线阅读"})
	live := BuildPreview(store.ActiveRecords(), "pv-legacy", now, true)
	live = ApplySelection(live, []string{"doc-1", "inuse-1"})

	if imported.Status != PreviewImported || imported.SchemaVersion != CurrentSchemaVersion {
		t.Fatalf("import header = %s schema %d", imported.Status, imported.SchemaVersion)
	}
	if len(imported.Entries) != len(live.Entries) {
		t.Fatalf("entry count imported=%d live=%d", len(imported.Entries), len(live.Entries))
	}
	for i := range live.Entries {
		if imported.Entries[i].ID != live.Entries[i].ID ||
			imported.Entries[i].Status != live.Entries[i].Status ||
			imported.Entries[i].RebuildCost != live.Entries[i].RebuildCost ||
			imported.Entries[i].SizeBytes != live.Entries[i].SizeBytes {
			t.Errorf("entry %d imported=%+v live=%+v", i, imported.Entries[i], live.Entries[i])
		}
	}
	if imported.SelectionSummary.ReclaimableBytes != live.SelectionSummary.ReclaimableBytes ||
		len(imported.SelectionSummary.BlockedIDs) != 1 ||
		imported.SelectionSummary.BlockedIDs[0] != "inuse-1" {
		t.Fatalf("imported summary = %+v", imported.SelectionSummary)
	}
}
