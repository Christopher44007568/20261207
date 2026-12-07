package catalog

import (
	"errors"
	"testing"
)

func TestCatalogPagesAndDeterministicSlices(t *testing.T) {
	cat := New()
	pages := cat.Pages()
	if len(pages) != 4 {
		t.Fatalf("expected 4 pages, got %d", len(pages))
	}
	for _, page := range pages {
		if page.Total != DefaultPageSize {
			t.Fatalf("page %s total = %d", page.ID, page.Total)
		}
	}

	first, page, err := cat.Fetch("audit", 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	second, _, err := cat.Fetch("audit", 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	if page.ID != "audit" || len(first) != 3 {
		t.Fatalf("unexpected result: page=%q count=%d", page.ID, len(first))
	}
	for i := range first {
		if first[i] != second[i] {
			t.Fatalf("record %d is not deterministic", i)
		}
		if first[i].Index != i+1 {
			t.Fatalf("record %d index = %d", i, first[i].Index)
		}
	}
}

func TestCatalogClampsFinalSlice(t *testing.T) {
	cat := New()
	records, page, err := cat.Fetch("orders", DefaultPageSize-5, 20)
	if err != nil {
		t.Fatal(err)
	}
	if page.ID != "orders" {
		t.Fatalf("page = %q", page.ID)
	}
	if len(records) != 5 {
		t.Fatalf("expected 5 clamped records, got %d", len(records))
	}
	if records[len(records)-1].Index != DefaultPageSize {
		t.Fatalf("last index = %d", records[len(records)-1].Index)
	}
}

func TestCatalogRejectsBadRangesWithReasons(t *testing.T) {
	cat := New()
	if _, _, err := cat.Fetch("missing", 0, 10); !errors.Is(err, ErrUnknownPage) {
		t.Fatalf("unknown page error = %v", err)
	}
	if _, _, err := cat.Fetch("audit", -1, 10); !errors.Is(err, ErrBadRange) {
		t.Fatalf("negative start error = %v", err)
	}
	if _, _, err := cat.Fetch("audit", 0, 0); !errors.Is(err, ErrBadRange) {
		t.Fatalf("zero limit error = %v", err)
	}
}
