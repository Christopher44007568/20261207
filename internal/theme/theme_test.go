package theme

import "testing"

func TestContrastRatioKnownPairs(t *testing.T) {
	cases := []struct {
		fg, bg string
		want   float64
	}{
		{"#000000", "#ffffff", 21},
		{"#ffffff", "#000000", 21},
		{"#ffe500", "#000000", 16.5},
		{"#0969da", "#ffffff", 5.2},
	}
	for _, tc := range cases {
		got, err := ContrastRatio(tc.fg, tc.bg)
		if err != nil {
			t.Fatalf("ContrastRatio(%s,%s) error: %v", tc.fg, tc.bg, err)
		}
		if diff := got - tc.want; diff > 0.35 || diff < -0.35 {
			t.Errorf("ContrastRatio(%s,%s)=%.2f want ~%.1f", tc.fg, tc.bg, got, tc.want)
		}
	}
}

func TestParseColorForms(t *testing.T) {
	if _, err := ParseColor("#fff"); err != nil {
		t.Fatalf("hex3: %v", err)
	}
	if c, err := ParseColor("rgb(255, 229, 0)"); err != nil || c.R != 255 || c.G != 229 || c.B != 0 {
		t.Fatalf("rgb parse = %+v err=%v", c, err)
	}
	if _, err := ParseColor("not-a-color"); err == nil {
		t.Fatal("expected error for bad color")
	}
	if _, err := ParseColor("#gg0000"); err == nil {
		t.Fatal("expected error for invalid hex")
	}
}

func TestValidateAcceptsDefaultAndRejectsBadCandidate(t *testing.T) {
	if errs := Validate(Default()); len(errs) != 0 {
		t.Fatalf("default theme should be valid, got %+v", errs)
	}
	bad := Default()
	bad.Schema = "wrong"
	bad.Outlines[ModeLight] = Outline{Color: "nope", Width: 99, Style: "blink", Offset: 40}
	errs := Validate(bad)
	if len(errs) < 4 {
		t.Fatalf("expected multiple field errors, got %+v", errs)
	}
	coords := map[string]bool{}
	for _, e := range errs {
		coords[e.Coordinate] = true
		if e.Coordinate == "" || e.Code == "" || e.Message == "" {
			t.Fatalf("field error must carry code/message/coordinate: %+v", e)
		}
	}
	if !coords["theme/outlines/light/color"] || !coords["theme/outlines/light/width"] {
		t.Fatalf("missing stable coordinates in %+v", errs)
	}
}

func TestVisibilityVerdicts(t *testing.T) {
	pass, err := EvaluateVisibility("#ffe500", "#000000", "#000000", 3)
	if err != nil {
		t.Fatal(err)
	}
	if !pass.Pass || pass.Level != "AAA" {
		t.Fatalf("yellow on black should pass AAA, got %+v", pass)
	}
	fail, err := EvaluateVisibility("#cccccc", "#ffffff", "#ffffff", 1)
	if err != nil {
		t.Fatal(err)
	}
	if fail.Pass || fail.Level != "FAIL" {
		t.Fatalf("low contrast grey on white should fail, got %+v", fail)
	}
}

func TestOcclusionGeometry(t *testing.T) {
	border := Rect{X: 100, Y: 100, Width: 80, Height: 40}
	ring := RingRect(border, 3, 2)
	if ring.X >= 100 || ring.Y >= 100 {
		t.Fatalf("ring should expand outside border, got %+v", ring)
	}
	clip := Rect{X: 0, Y: 0, Width: 120, Height: 120}
	rep := MeasureOcclusion(ring, &clip, nil)
	if rep.ClippedFraction <= 0 {
		t.Fatalf("ring crossing clip edge should be clipped, got %+v", rep)
	}
	blocker := Rect{X: ring.X + ring.Width*0.2, Y: ring.Y, Width: ring.Width * 0.5, Height: ring.Height}
	rep2 := MeasureOcclusion(ring, nil, []Rect{blocker})
	if !rep2.Occluded || rep2.Severity == "none" {
		t.Fatalf("overlapping blocker should occlude ring, got %+v", rep2)
	}
	clear := MeasureOcclusion(ring, nil, []Rect{{X: 0, Y: 0, Width: 1, Height: 1}})
	if clear.Occluded {
		t.Fatalf("distant blocker must not occlude, got %+v", clear)
	}
}
