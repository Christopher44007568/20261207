package version

import "testing"

func TestCompare(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"1", "2", -1},
		{"2", "1", 1},
		{"2", "2", 0},
		{"v1", "2", -1},
		{"2.0", "2", 0},
		{"1.9", "2.0", -1},
		{"3", "2", 1},
	}
	for _, c := range cases {
		if got := Compare(c.a, c.b); got != c.want {
			t.Errorf("Compare(%q,%q) = %d, want %d", c.a, c.b, got, c.want)
		}
	}
}

func TestCheckLegacyMigration(t *testing.T) {
	r := Check(Legacy, Current, true)
	if r.Relation != "older" || !r.Migratable || !r.Migrated || !r.Compatible || !r.Supported {
		t.Fatalf("unexpected report: %+v", r)
	}
	if r.From != 1 || r.To != 2 {
		t.Fatalf("bad versions: %+v", r)
	}
}

func TestCheckSameAndNewer(t *testing.T) {
	same := Check(Current, Current, false)
	if same.Relation != "same" || !same.Compatible || same.Migratable {
		t.Fatalf("same report wrong: %+v", same)
	}
	newer := Check(99, Current, false)
	if newer.Relation != "newer" || newer.Compatible || newer.Migratable || newer.Supported {
		t.Fatalf("newer report wrong: %+v", newer)
	}
}

func TestCheckStringInvalid(t *testing.T) {
	if _, err := CheckString("abc", "2"); err == nil {
		t.Fatal("expected error for invalid version")
	}
	r, err := CheckString("v1", "v2")
	if err != nil {
		t.Fatal(err)
	}
	if r.Relation != "older" {
		t.Fatalf("expected older, got %+v", r)
	}
}
