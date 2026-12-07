package store

import (
	"errors"
	"testing"
)

func sampleReq(id string) ImportRequest {
	return ImportRequest{
		ImportID:  id,
		Session:   "sess-9",
		File:      "config.yaml",
		LeftRev:   "rev-a",
		RightRev:  "rev-b",
		LeftText:  "one\ntwo\nthree\n",
		RightText: "one\nTWO\nthree\n",
	}
}

func TestImportIdempotentReusesResult(t *testing.T) {
	s := New()

	first, reused, err := s.Import(sampleReq("imp-1"))
	if err != nil || reused {
		t.Fatalf("first import: reused=%v err=%v", reused, err)
	}
	if len(first.Hunks) != 1 || first.Hunks[0].Handled {
		t.Fatalf("unexpected first result: %+v", first.Hunks)
	}

	// Mark the hunk handled, then replay: the same business result and
	// its handled state must come back rather than a fresh computation.
	if err := s.SetHandled("imp-1", first.Hunks[0].ID, true); err != nil {
		t.Fatal(err)
	}

	replay := sampleReq("imp-1")
	replay.RightText = "completely different payload\n"
	second, reused, err := s.Import(replay)
	if err != nil || !reused {
		t.Fatalf("replay must reuse: reused=%v err=%v", reused, err)
	}
	if second != first {
		t.Fatal("replay returned a different record")
	}
	if !second.Hunks[0].Handled {
		t.Fatal("reused result lost handled state")
	}
	if second.Reused != true {
		t.Fatal("record must flag itself as reused")
	}

	other, reused, _ := s.Import(sampleReq("imp-2"))
	if reused || other == first {
		t.Fatal("different importId must produce a new record")
	}
}

func TestImportValidation(t *testing.T) {
	s := New()
	req := sampleReq("")
	if _, _, err := s.Import(req); err == nil {
		t.Fatal("missing importId must be rejected")
	}
}

func TestSetHandledNotFound(t *testing.T) {
	s := New()
	if err := s.SetHandled("nope", "h0", true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("want ErrNotFound, got %v", err)
	}
	rec, _, _ := s.Import(sampleReq("imp-1"))
	if err := s.SetHandled("imp-1", "missing", true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("want ErrNotFound for hunk, got %v", err)
	}
	if err := s.SetHandled("imp-1", rec.Hunks[0].ID, true); err != nil {
		t.Fatalf("valid handled flip failed: %v", err)
	}
}
