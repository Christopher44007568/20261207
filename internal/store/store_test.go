package store

import (
	"path/filepath"
	"testing"
	"time"

	"slot-bubble-debugger/internal/version"
)

func TestTaskNumberFormatAndDailySequence(t *testing.T) {
	now := time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)
	if got := TaskNumber(now, 1); got != "SBD-20261207-0001" {
		t.Fatalf("unexpected task number %q", got)
	}
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	n1, err := s.NextTaskNo(now)
	if err != nil {
		t.Fatal(err)
	}
	n2, err := s.NextTaskNo(now.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if n1 != "SBD-20261207-0001" || n2 != "SBD-20261207-0002" {
		t.Fatalf("sequence wrong: %s %s", n1, n2)
	}
	nextDay, err := s.NextTaskNo(now.Add(24 * time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if nextDay != "SBD-20261208-0001" {
		t.Fatalf("daily reset wrong: %s", nextDay)
	}
	// Reopen: sequence must persist.
	s2, err := Open(filepath.Join(dir))
	if err != nil {
		t.Fatal(err)
	}
	n3, err := s2.NextTaskNo(now.Add(25 * time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if n3 != "SBD-20261208-0002" {
		t.Fatalf("persisted sequence wrong: %s", n3)
	}
}

func TestTaskAndImportLifecycle(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	no, err := s.NextTaskNo(time.Now())
	if err != nil {
		t.Fatal(err)
	}
	vc := version.Check(1, version.Current, true)
	task := &TaskRecord{
		TaskNo: no, Kind: "rerun", SourceTaskNo: "OLD-1", ImportID: "IMP-0001",
		SchemaVersion: version.Current, VersionCheck: &vc, Status: "ready",
	}
	if err := s.CreateTask(task); err != nil {
		t.Fatal(err)
	}
	imp := &ImportRecord{SourceVersion: 1, VersionCheck: vc, Migrated: true, Bundle: []byte(`{"schemaVersion":2}`)}
	if err := s.AddImport(imp); err != nil {
		t.Fatal(err)
	}
	if imp.ImportID != "IMP-0001" {
		t.Fatalf("import id = %q", imp.ImportID)
	}
	got, err := s.GetTask(no)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != "ready" || got.VersionCheck.Relation != "older" {
		t.Fatalf("task not stored: %+v", got)
	}
	run, err := s.AddRun(no, RunRecord{ReplayOrder: []string{"L2", "L1"}, Steps: 2, Executed: 2, Summary: "ok"})
	if err != nil {
		t.Fatal(err)
	}
	if run.RunID != "RUN-0001" {
		t.Fatalf("run id = %q", run.RunID)
	}
	got, _ = s.GetTask(no)
	if got.Status != "completed" || len(got.Runs) != 1 {
		t.Fatalf("run not attached: %+v", got)
	}
	if _, err := s.GetTask("SBD-NOPE"); err != ErrNotFound {
		t.Fatalf("expected ErrNotFound, got %v", err)
	}
	snap := s.Snapshot()
	if len(snap.Tasks) != 1 || len(snap.Imports) != 1 {
		t.Fatalf("snapshot counts wrong: %+v", snap)
	}
}
