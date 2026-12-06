package snap_test

import (
	"encoding/json"
	"testing"

	"snapreader/internal/snap"
)

func TestBuildV2TargetsIncorporateMarginAndPadding(t *testing.T) {
	cfg := snap.DefaultLayout()
	resp, err := snap.BuildV2(cfg)
	if err != nil {
		t.Fatalf("BuildV2: %v", err)
	}
	if resp.Schema != snap.SchemaV2 || resp.Version != "v2" {
		t.Fatalf("unexpected schema/version: %s %s", resp.Schema, resp.Version)
	}
	if len(resp.Targets) != cfg.Count {
		t.Fatalf("target count = %d, want %d", len(resp.Targets), cfg.Count)
	}
	first := resp.Targets[0]
	if first.X != 0 {
		t.Fatalf("first target should clamp to 0, got %d", first.X)
	}
	second := resp.Targets[1]
	wantX := (cfg.ItemWidth + cfg.Gap) - cfg.ScrollMargin - cfg.ScrollPadding
	if second.X != wantX {
		t.Fatalf("second target x = %d, want %d", second.X, wantX)
	}
	if second.Left != cfg.ItemWidth+cfg.Gap {
		t.Fatalf("left = %d, want %d", second.Left, cfg.ItemWidth+cfg.Gap)
	}
}

func TestV1EmitsLegacyShapeOnly(t *testing.T) {
	resp, err := snap.BuildV1(snap.DefaultLayout())
	if err != nil {
		t.Fatalf("BuildV1: %v", err)
	}
	if resp.Schema != snap.SchemaV1 {
		t.Fatalf("schema = %s, want %s", resp.Schema, snap.SchemaV1)
	}
	raw, err := json.Marshal(resp)
	if err != nil {
		t.Fatal(err)
	}
	var generic map[string]any
	if err := json.Unmarshal(raw, &generic); err != nil {
		t.Fatal(err)
	}
	if _, ok := generic["targets"]; ok {
		t.Fatal("v1 must not expose v2 targets")
	}
	b0 := resp.Boundaries[0]
	if b0.StartX != 0 || b0.EndX <= b0.StartX {
		t.Fatalf("bad legacy boundary: %+v", b0)
	}
}

func TestParseVersion(t *testing.T) {
	cases := map[string]string{
		"": "v2", "v2": "v2", "V1": "v1", "v1": "v1",
	}
	for input, want := range cases {
		got, err := snap.ParseVersion(input)
		if err != nil {
			t.Fatalf("ParseVersion(%q): %v", input, err)
		}
		if got != want {
			t.Fatalf("ParseVersion(%q) = %q, want %q", input, got, want)
		}
	}
	if _, err := snap.ParseVersion("v9"); err == nil {
		t.Fatal("unknown version must error")
	}
}

func TestLayoutValidation(t *testing.T) {
	bad := []snap.LayoutConfig{
		{Count: 0, ItemWidth: 10, ContainerWidth: 100},
		{Count: 3, ItemWidth: -1, ContainerWidth: 100},
		{Count: 3, ItemWidth: 10, ScrollPadding: 8, ScrollMargin: 4},
	}
	for i, cfg := range bad {
		if _, err := snap.BuildV2(cfg); err == nil {
			t.Fatalf("case %d: expected validation error", i)
		}
	}
}

func TestSnapStartXClampsAtZero(t *testing.T) {
	ch := snap.ChapterSpec{OffsetX: 5}
	if got := snap.SnapStartX(ch, 24, 8); got != 0 {
		t.Fatalf("got %d, want clamped 0", got)
	}
}
