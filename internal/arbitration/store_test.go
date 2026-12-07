package arbitration

import (
	"path/filepath"
	"testing"
	"time"
)

func testStore(t *testing.T) *Store {
	t.Helper()
	s, err := NewStore(filepath.Join(t.TempDir(), "journal.jsonl"), "test-service")
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	return s
}

func sampleDecision(dedup string) Decision {
	return Decision{
		ID:           "cmd-1",
		TrackID:      "track-a",
		TrackVersion: 1,
		Command:      "play",
		Source:       "page",
		Verdict:      "accepted",
		ClientTime:   time.Now().UTC(),
		DedupKey:     dedup,
	}
}

func TestAcceptAssignsMonotonicVersionAndResponseTime(t *testing.T) {
	s := testStore(t)
	first, created := s.Accept(sampleDecision(""))
	if !created || first.Record.Version != 1 {
		t.Fatalf("first accept: created=%v version=%d", created, first.Record.Version)
	}
	if first.ServiceName != "test-service" || first.ResponseTime.IsZero() {
		t.Fatalf("response metadata missing: %+v", first)
	}

	second, created := s.Accept(sampleDecision(""))
	if !created || second.Record.Version != 2 {
		t.Fatalf("second accept: created=%v version=%d", created, second.Record.Version)
	}
	if !second.Record.ServerTime.Equal(second.ResponseTime) {
		t.Fatal("serverTime and responseTime should be the same instant")
	}
}

func TestDedupKeyReturnsOriginalVerdict(t *testing.T) {
	s := testStore(t)
	d := sampleDecision("v1:play")
	first, created := s.Accept(d)
	if !created {
		t.Fatal("first command must be created")
	}

	repeat := d
	repeat.ID = "cmd-2"
	repeat.Source = "headset"
	again, created := s.Accept(repeat)
	if created {
		t.Fatal("repeated command must not create a second record")
	}
	if again.Record.ID != first.Record.ID || again.Record.Version != first.Record.Version {
		t.Fatalf("dedup returned different record: %+v vs %+v", again.Record, first.Record)
	}
	if s.LatestVersion() != 1 {
		t.Fatalf("version advanced on duplicate: %d", s.LatestVersion())
	}
}

func TestSinceAndUnknownVersion(t *testing.T) {
	s := testStore(t)
	s.Accept(sampleDecision(""))
	s.Accept(sampleDecision(""))

	page, err := s.Since(1)
	if err != nil {
		t.Fatalf("Since: %v", err)
	}
	if len(page.Records) != 1 || page.Records[0].Version != 2 {
		t.Fatalf("unexpected page: %+v", page.Records)
	}
	if page.Latest != 2 || page.ResponseTime.IsZero() {
		t.Fatalf("list response metadata wrong: %+v", page)
	}

	if _, err := s.Since(99); err != ErrUnknownVersion {
		t.Fatalf("expected ErrUnknownVersion, got %v", err)
	}
}

func TestPersistAcrossRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "journal.jsonl")
	s, err := NewStore(path, "test-service")
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	s.Accept(sampleDecision("v1:play"))

	reopened, err := NewStore(path, "test-service")
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	if reopened.LatestVersion() != 1 {
		t.Fatalf("version lost across restart: %d", reopened.LatestVersion())
	}
	again, created := reopened.Accept(sampleDecision("v1:play"))
	if created || again.Record.Version != 1 {
		t.Fatalf("dedup state lost across restart: created=%v record=%+v", created, again.Record)
	}
}
