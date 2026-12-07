package offlinepack

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestExpiredFileMovesToExplicitHistoryArea(t *testing.T) {
	engine := newSeededEngine(t)
	state := engine.State()
	expired := findVersion(state.Versions["att-expired"], 1)
	originalAbs := engine.MustResolve(expired.Path)
	originalBytes, err := os.ReadFile(originalAbs)
	if err != nil {
		t.Fatalf("read expired fixture: %v", err)
	}

	entries, records, err := engine.ArchiveExpired(time.Now())
	if err != nil {
		t.Fatalf("ArchiveExpired: %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("archived entries = %d, want 1", len(entries))
	}
	entry := entries[0]
	if entry.MaterialID != "att-expired" || entry.Version != 1 || entry.Reason != "expired" {
		t.Fatalf("unexpected history entry: %+v", entry)
	}
	assertFileMissing(t, originalAbs)
	archivedAbs := engine.MustResolve(entry.ArchivedPath)
	assertFileExists(t, archivedAbs)
	archivedBytes, err := os.ReadFile(archivedAbs)
	if err != nil {
		t.Fatalf("read archived file: %v", err)
	}
	if string(archivedBytes) != string(originalBytes) {
		t.Fatal("archived content differs from original expired file")
	}
	if filepath.Dir(entry.ArchivedPath) != filepath.ToSlash(filepath.Join("history", time.Now().UTC().Format("20060102"))) {
		t.Fatalf("history path not date-partitioned: %s", entry.ArchivedPath)
	}
	if _, err := os.Stat(engine.HistoryManifestPath()); err != nil {
		t.Fatalf("history manifest missing: %v", err)
	}

	persisted := engine.State()
	if len(persisted.History) != 1 {
		t.Fatalf("persisted history entries = %d", len(persisted.History))
	}
	version := findVersion(persisted.Versions["att-expired"], 1)
	if version.State != VersionArchived || version.ArchivedPath == "" {
		t.Fatalf("version was not marked archived: %+v", version)
	}
	item := persisted.Queue.Items["qi-expired"]
	if item.Status != ItemBlocked {
		t.Fatalf("expired queue item status = %s, want blocked", item.Status)
	}
	if len(records) == 0 || records[0].OK {
		t.Fatalf("expected failed revalidation record after archive: %+v", records)
	}

	second, _, err := engine.ArchiveExpired(time.Now())
	if err != nil {
		t.Fatalf("second ArchiveExpired: %v", err)
	}
	if len(second) != 0 {
		t.Fatalf("archive must be idempotent, got %d new entries", len(second))
	}
}
