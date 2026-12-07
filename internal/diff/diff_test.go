package diff

import "testing"

func TestComputeBasic(t *testing.T) {
	rows := Compute("a\nb\nc\n", "a\nB\nc\n")
	var ops []Op
	for _, r := range rows {
		ops = append(ops, r.Op)
	}
	want := []Op{OpEqual, OpDel, OpAdd, OpEqual}
	if len(ops) != len(want) {
		t.Fatalf("got %v, want %v", ops, want)
	}
	for i := range want {
		if ops[i] != want[i] {
			t.Fatalf("row %d: got %s, want %s", i, ops[i], want[i])
		}
	}
	del := rows[1]
	if del.Left == nil || del.Left.LineNo != 2 || del.Right != nil {
		t.Fatalf("deleted row wrong shape: %+v", del)
	}
	add := rows[2]
	if add.Right == nil || add.Right.LineNo != 2 || add.Left != nil {
		t.Fatalf("added row wrong shape: %+v", add)
	}
}

func TestComputeEmpty(t *testing.T) {
	if rows := Compute("", ""); len(rows) != 0 {
		t.Fatalf("empty inputs should yield no rows, got %d", len(rows))
	}
	rows := Compute("", "x\n")
	if len(rows) != 1 || rows[0].Op != OpAdd {
		t.Fatalf("pure addition wrong: %+v", rows)
	}
}

func TestGroupHunksAndUnhandled(t *testing.T) {
	src := Source{ImportID: "imp-1", File: "doc.txt", LeftRev: "v1", RightRev: "v2"}
	rows := Compute("a\nb\nc\nd\ne\nf\ng\n", "a\nB\nc\nd\ne\nf\nG\n")
	rows, hunks := GroupHunks(rows, src)

	if len(hunks) != 2 {
		t.Fatalf("want 2 hunks, got %d: %+v", len(hunks), hunks)
	}
	for _, h := range hunks {
		if h.Source.ImportID != "imp-1" || h.Source.File != "doc.txt" {
			t.Fatalf("hunk missing source: %+v", h.Source)
		}
		if h.Handled {
			t.Fatalf("new hunks must start unhandled")
		}
		if h.AddCount != 1 || h.DelCount != 1 {
			t.Fatalf("hunk counts wrong: %+v", h)
		}
		if rows[h.RowStart].HunkID != h.ID || rows[h.RowEnd].HunkID != h.ID {
			t.Fatalf("hunk row range not attached: %+v", h)
		}
	}
	if got := UnhandledHunks(hunks); len(got) != 2 {
		t.Fatalf("want 2 unhandled, got %v", got)
	}
	hunks[0].Handled = true
	if got := UnhandledHunks(hunks); len(got) != 1 || got[0] != hunks[1].ID {
		t.Fatalf("unhandled filter wrong after handling: %v", got)
	}
}

func TestAllEqualHasNoHunks(t *testing.T) {
	rows, hunks := GroupHunks(Compute("a\nb\n", "a\nb\n"), Source{})
	if len(hunks) != 0 {
		t.Fatalf("identical text must produce no hunks, got %d", len(hunks))
	}
	for _, r := range rows {
		if r.HunkID != "" {
			t.Fatalf("equal rows must not reference a hunk: %+v", r)
		}
	}
}
