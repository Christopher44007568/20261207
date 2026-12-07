package table

import "testing"

func TestClampWindow(t *testing.T) {
	cases := []struct {
		name               string
		start, limit, n    int
		wantStart, wantEnd int
	}{
		{"normal range", 10, 20, 100, 10, 29},
		{"negative start falls back", -5, 10, 100, 1, 10},
		{"zero limit default", 1, 0, 100, 1, 50},
		{"oversized limit capped", 1, 500, 100, 1, MaxWindowSize},
		{"start beyond total pins to last row", 200, 10, 100, 100, 100},
		{"empty dataset", 1, 10, 0, 0, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gotStart, gotEnd := ClampWindow(tc.start, tc.limit, tc.n)
			if gotStart != tc.wantStart || gotEnd != tc.wantEnd {
				t.Fatalf("got (%d,%d), want (%d,%d)",
					gotStart, gotEnd, tc.wantStart, tc.wantEnd)
			}
		})
	}
}

func TestBuildWindowBounded(t *testing.T) {
	store := New(250)
	snap := store.Snapshot()
	window := BuildWindow(snap, 200, 200+500-1)
	if len(window.Rows) > MaxWindowSize {
		t.Fatalf("window returned %d rows, cap is %d", len(window.Rows), MaxWindowSize)
	}
	if window.Start != 200 || window.End != 250 {
		t.Fatalf("unexpected span %d-%d", window.Start, window.End)
	}
	if window.Rows[0].Index != 200 || window.Rows[0].ID != 200 {
		t.Fatalf("identity mismatch: %+v", window.Rows[0])
	}
}

func TestSortUpdatesRevisionAndOrder(t *testing.T) {
	store := New(10)
	before := store.Revision()
	store.SetSort([]Sort{{Column: "id", Order: "desc"}})
	after := store.Revision()
	if after <= before {
		t.Fatalf("revision should bump on sort: before=%d after=%d", before, after)
	}
	snap := store.Snapshot()
	if snap.Order[0] != 10 || snap.Order[9] != 1 {
		t.Fatalf("descending order not applied: %v", snap.Order)
	}

	// Unknown columns/orders must be ignored instead of panicking.
	store.SetSort([]Sort{{Column: "nope", Order: "weird"}, {Column: "id", Order: "asc"}})
	if got := store.Snapshot().Order[0]; got != 1 {
		t.Fatalf("fallback sort not applied, first id=%d", got)
	}
}

func TestSelectionSpanAndAnnouncement(t *testing.T) {
	store := New(30)
	store.SetSort([]Sort{{Column: "id", Order: "desc"}})
	store.SetSelection([]int{30, 1, 15})
	snap := store.Snapshot()

	summary := BuildSummary(snap, 2, "name", 1, 10)
	if summary.SelectedCount != 3 {
		t.Fatalf("selected count = %d, want 3", summary.SelectedCount)
	}
	// In descending order id 30 is position 1 and id 1 is position 30.
	if summary.Selection.Start != 1 || summary.Selection.End != 30 {
		t.Fatalf("selection span = %+v", summary.Selection)
	}
	if summary.Current.Row != 2 || summary.Current.Column != "name" {
		t.Fatalf("current cell = %+v", summary.Current)
	}
	if summary.Announcement == "" {
		t.Fatal("announcement must not be empty")
	}
	if !contains(summary.Announcement, "共 30 行 5 列") {
		t.Fatalf("announcement missing totals: %q", summary.Announcement)
	}
	if !contains(summary.Announcement, "已选择第 1 到 30 行，共 3 行") {
		t.Fatalf("announcement missing selection: %q", summary.Announcement)
	}
}

func TestBuildSummaryClampsIdentity(t *testing.T) {
	store := New(12)
	snap := store.Snapshot()
	summary := BuildSummary(snap, 999, "ghost", 1, 5)
	if summary.Current.Row != 12 {
		t.Fatalf("row should clamp to last, got %d", summary.Current.Row)
	}
	if summary.Current.Column != "id" {
		t.Fatalf("unknown column should fall back, got %q", summary.Current.Column)
	}
	if summary.ViewEnd != 5 {
		t.Fatalf("view end = %d, want 5", summary.ViewEnd)
	}
}

func contains(haystack, needle string) bool {
	return len(haystack) >= len(needle) &&
		(indexOf(haystack, needle) >= 0)
}

func indexOf(haystack, needle string) int {
	for i := 0; i+len(needle) <= len(haystack); i++ {
		if haystack[i:i+len(needle)] == needle {
			return i
		}
	}
	return -1
}
