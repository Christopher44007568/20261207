package store_test

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"offlinequeue/internal/domain"
	"offlinequeue/internal/store"
)

func TestAtomicSnapshotAndAuditDurability(t *testing.T) {
	dir := t.TempDir()
	s, err := store.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 7, 4, 0, 0, 0, time.UTC)
	st := &domain.State{
		SchemaVersion: 1,
		QueueID:       "queue-test",
		Operations:    []*domain.Operation{{ID: "op-1", Status: domain.StatusQueued, Sequence: 1}},
		Groups:        map[string]*domain.Group{"g-1": {ID: "g-1", Status: domain.GroupActive}},
		Checkpoint:    domain.Checkpoint{LastOperationID: "op-1", LastSequence: 1, ConfirmedAt: now},
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	receipt, err := s.SaveState(st)
	if err != nil {
		t.Fatal(err)
	}
	if !receipt.Synced || receipt.Bytes <= 0 || len(receipt.SHA256) != 64 {
		t.Fatalf("bad disk receipt: %+v", receipt)
	}
	if _, err := os.Stat(filepath.Join(dir, store.StateFileName)); err != nil {
		t.Fatalf("state file missing: %v", err)
	}
	leftovers, err := filepath.Glob(filepath.Join(dir, ".queue-state-*.tmp"))
	if err != nil {
		t.Fatal(err)
	}
	if len(leftovers) != 0 {
		t.Fatal("temporary snapshot file should be renamed away")
	}

	loaded, found, err := s.LoadState()
	if err != nil || !found {
		t.Fatalf("load state found=%v err=%v", found, err)
	}
	if loaded.QueueID != "queue-test" || len(loaded.Operations) != 1 {
		t.Fatalf("unexpected loaded state: %+v", loaded)
	}

	event := domain.AuditEvent{ID: "aud-1", At: now, Kind: "test", Message: "durable audit"}
	if err := s.AppendAudit(event); err != nil {
		t.Fatal(err)
	}
	events, err := s.ReadAudit(10)
	if err != nil || len(events) != 1 || events[0].ID != "aud-1" {
		t.Fatalf("audit events=%+v err=%v", events, err)
	}
}
