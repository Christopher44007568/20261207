package server

import (
	"errors"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func newTestStore(t *testing.T) *Store {
	t.Helper()
	s, err := OpenStore(filepath.Join(t.TempDir(), "layout.json"))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func waitRun(t *testing.T, o *Orchestrator, id string) *Run {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		r := o.RunByID(id)
		if r != nil && r.Status != RunRunning {
			return r
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("run %s did not finish", id)
	return nil
}

func TestDuplicateNamesBlockSave(t *testing.T) {
	s := newTestStore(t)
	base := s.Get()
	dup := &Layout{Slots: []*Slot{
		{ID: "a", Name: "头部"},
		{ID: "b", Name: "头部"}, // duplicate at top level
		{ID: "c", Name: "主体", Children: []*Slot{
			{ID: "d", Name: "头部"}, // duplicate via nesting
		}},
	}}
	_, err := s.Save(dup, base.Version)
	var ve *ValidationError
	if !errors.As(err, &ve) {
		t.Fatalf("expected ValidationError, got %v", err)
	}
	if len(ve.Problems) == 0 {
		t.Fatal("expected problems listed")
	}
	if got := s.Get().Version; got != base.Version {
		t.Fatalf("version must not advance on rejected save, got %d", got)
	}
}

func TestVersionConflictOnConcurrentSave(t *testing.T) {
	s := newTestStore(t)
	v := s.Get().Version
	a := &Layout{Slots: []*Slot{{ID: "a", Name: "甲"}}}
	b := &Layout{Slots: []*Slot{{ID: "b", Name: "乙"}}}
	if _, err := s.Save(a, v); err != nil {
		t.Fatal(err)
	}
	_, err := s.Save(b, v) // stale base version
	var ce *ConflictError
	if !errors.As(err, &ce) {
		t.Fatalf("expected ConflictError, got %v", err)
	}
	if got := s.Get().Slots[0].Name; got != "甲" {
		t.Fatalf("stale writer overwrote layout: %q", got)
	}
}

func TestRetryProducesVerifiableEvidence(t *testing.T) {
	s := newTestStore(t)
	var calls atomic.Int32
	o := NewOrchestrator(s, func(slot *Slot, try int) error {
		calls.Add(1)
		if try < 3 {
			return errors.New("transient")
		}
		return nil
	})
	o.SetRetryPolicy(3, time.Millisecond)
	run, err := o.Start()
	if err != nil {
		t.Fatal(err)
	}
	done := waitRun(t, o, run.ID)
	if done.Status != RunSucceeded {
		t.Fatalf("status = %s, detail = %s", done.Status, done.Detail)
	}
	if done.RetriesTotal == 0 {
		t.Fatal("expected retries recorded")
	}
	// Evidence: per-step attempts must be ordered and reach try 3.
	bySlot := map[string][]Attempt{}
	for _, a := range done.Attempts {
		bySlot[a.SlotID] = append(bySlot[a.SlotID], a)
	}
	if len(bySlot) != len(Flatten(s.Get().Slots)) {
		t.Fatalf("attempt evidence missing slots: %v", bySlot)
	}
	for id, attempts := range bySlot {
		for i, a := range attempts {
			if a.Try != i+1 {
				t.Fatalf("slot %s attempt %d out of order", id, i)
			}
		}
		if last := attempts[len(attempts)-1]; !last.OK || last.Try != 3 {
			t.Fatalf("slot %s did not succeed on try 3: %+v", id, last)
		}
	}
}

func TestRunFailsAfterExhaustingRetries(t *testing.T) {
	s := newTestStore(t)
	o := NewOrchestrator(s, func(slot *Slot, try int) error {
		return errors.New("always fails")
	})
	o.SetRetryPolicy(2, time.Millisecond)
	run, _ := o.Start()
	done := waitRun(t, o, run.ID)
	if done.Status != RunFailed {
		t.Fatalf("status = %s", done.Status)
	}
	for _, a := range done.Attempts {
		if a.OK {
			t.Fatalf("unexpected ok attempt: %+v", a)
		}
	}
}

func TestNewRunAfterFinishGetsFreshIdentity(t *testing.T) {
	s := newTestStore(t)
	o := NewOrchestrator(s, func(slot *Slot, try int) error { return nil })
	o.SetRetryPolicy(1, 0)
	r1, _ := o.Start()
	waitRun(t, o, r1.ID)
	r2, err := o.Start()
	if err != nil {
		t.Fatal(err)
	}
	waitRun(t, o, r2.ID)
	if r1.ID == r2.ID || r1.Generation == r2.Generation {
		t.Fatalf("run identity must rotate: %q/%d vs %q/%d", r1.ID, r1.Generation, r2.ID, r2.Generation)
	}
	if r2.Generation != r1.Generation+1 {
		t.Fatalf("generation must increase monotonically: %d -> %d", r1.Generation, r2.Generation)
	}
}

func TestConcurrentModificationAbortsRun(t *testing.T) {
	s := newTestStore(t)
	started := make(chan struct{})
	release := make(chan struct{})
	var once atomic.Bool
	o := NewOrchestrator(s, func(slot *Slot, try int) error {
		if once.CompareAndSwap(false, true) {
			close(started)
			<-release // hold the run while we mutate the layout
		}
		return nil
	})
	o.SetRetryPolicy(1, 0)
	run, err := o.Start()
	if err != nil {
		t.Fatal(err)
	}
	<-started
	// Concurrent edit around the nested-slot section while the run is active.
	cur := s.Get()
	cur.Slots = append(cur.Slots, &Slot{ID: "extra", Name: "附加"})
	if _, err := s.Save(cur, cur.Version); err != nil {
		t.Fatal(err)
	}
	close(release)
	done := waitRun(t, o, run.ID)
	if done.Status != RunConflict {
		t.Fatalf("status = %s, want conflict; detail=%s", done.Status, done.Detail)
	}
	// Recovery: a follow-up run on the settled layout must succeed with a new ID.
	r2, err := o.Start()
	if err != nil {
		t.Fatal(err)
	}
	if r2.ID == run.ID {
		t.Fatal("recovery run reused the old run ID")
	}
	done2 := waitRun(t, o, r2.ID)
	if done2.Status != RunSucceeded {
		t.Fatalf("recovery run status = %s", done2.Status)
	}
}

func TestOnlyOneActiveRun(t *testing.T) {
	s := newTestStore(t)
	block := make(chan struct{})
	var once atomic.Bool
	o := NewOrchestrator(s, func(slot *Slot, try int) error {
		if once.CompareAndSwap(false, true) {
			<-block
		}
		return nil
	})
	if _, err := o.Start(); err != nil {
		t.Fatal(err)
	}
	if _, err := o.Start(); !errors.Is(err, ErrRunActive) {
		t.Fatalf("expected ErrRunActive, got %v", err)
	}
	close(block)
}

func TestStorePersistsAcrossReopen(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "layout.json")
	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	cur := s.Get()
	cur.Unassigned = append(cur.Unassigned, UnassignedItem{SlotID: "x", SlotName: "旧槽", Content: "遗留内容"})
	saved, err := s.Save(cur, cur.Version)
	if err != nil {
		t.Fatal(err)
	}
	s2, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	got := s2.Get()
	if got.Version != saved.Version || len(got.Unassigned) != 1 || got.Unassigned[0].Content != "遗留内容" {
		t.Fatalf("persistence round-trip failed: %+v", got)
	}
}
