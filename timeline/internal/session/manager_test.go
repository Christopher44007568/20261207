package session

import (
	"errors"
	"testing"
	"time"

	"timeline/internal/timeline"
)

func newTestManager() (*Manager, *timeline.Store) {
	store := timeline.NewStore(timeline.SeedEvents())
	return NewManager(store), store
}

func TestParallelSessionsAreIsolatedAndClosedReleasesResources(t *testing.T) {
	mgr, _ := newTestManager()
	s1 := mgr.Open("entry-a", timeline.Query{})
	s2 := mgr.Open("entry-b", timeline.Query{})
	if s1.ID == s2.ID || mgr.ActiveCount() != 2 {
		t.Fatalf("parallel sessions must be isolated: %+v %+v count=%d", s1, s2, mgr.ActiveCount())
	}

	if err := mgr.Close(s1.ID); err != nil {
		t.Fatal(err)
	}
	if mgr.ActiveCount() != 1 {
		t.Fatalf("closed session resources should be released, count=%d", mgr.ActiveCount())
	}
	if _, err := mgr.Get(s1.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("closed session must be gone, got %v", err)
	}
	select {
	case <-s1.Done():
	default:
		t.Fatal("cancel channel must be closed on Close")
	}
	if err := mgr.Close(s1.ID); err != nil {
		t.Fatalf("double close should be idempotent, got %v", err)
	}
	if err := mgr.Close(s2.ID); err != nil {
		t.Fatal(err)
	}
}

func TestWritebackStaysPendingUntilUserConfirms(t *testing.T) {
	mgr, store := newTestManager()
	sess := mgr.Open("entry-a", timeline.Query{})

	ev, _ := store.Get("evt-07")
	ev.Status = "done"
	updated, err := mgr.Writeback(sess.ID, ev)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Status != StatusWritebackPending {
		t.Fatalf("after writeback status must be pending, got %q", updated.Status)
	}
	if got, _ := store.Get("evt-07"); got.Status != "done" {
		t.Fatalf("writeback should persist data: %+v", got)
	}

	// 未确认直接再次确认之外的路径不能成功；先验证状态仍非成功。
	if updated.Status == StatusConfirmed {
		t.Fatal("session must not be marked success before user confirmation")
	}

	confirmed, err := mgr.Confirm(sess.ID)
	if err != nil {
		t.Fatal(err)
	}
	if confirmed.Status != StatusConfirmed {
		t.Fatalf("expected confirmed, got %q", confirmed.Status)
	}
	if confirmed.ConfirmAt.IsZero() {
		t.Fatal("confirm timestamp missing")
	}
	if err := mgr.Close(sess.ID); err != nil {
		t.Fatal(err)
	}
}

func TestConfirmRejectedBeforeWriteback(t *testing.T) {
	mgr, _ := newTestManager()
	sess := mgr.Open("entry-a", timeline.Query{})
	if _, err := mgr.Confirm(sess.ID); err == nil {
		t.Fatal("confirm without writeback must be rejected")
	}
	_ = mgr.Close(sess.ID)
}

func TestWritebackRejectedAfterClose(t *testing.T) {
	mgr, store := newTestManager()
	sess := mgr.Open("entry-a", timeline.Query{})
	_ = mgr.Close(sess.ID)

	ev, _ := store.Get("evt-01")
	done := make(chan error, 1)
	go func() {
		_, err := mgr.Writeback(sess.ID, ev)
		done <- err
	}()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("writeback after close must fail and never mark success")
		}
	case <-time.After(time.Second):
		t.Fatal("writeback after close hung")
	}
}
