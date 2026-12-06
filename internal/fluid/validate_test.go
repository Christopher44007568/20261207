package fluid

import (
	"errors"
	"math"
	"testing"
)

func TestDefaultConfigPassesValidation(t *testing.T) {
	if err := Validate(DefaultConfig("exp-1")); err != nil {
		t.Fatalf("default config must validate, got %v", err)
	}
}

func TestIllegalScaleBlocksSave(t *testing.T) {
	cfg := DefaultConfig("exp-1")
	cfg.Body.MinRem = 99 // outside [0.5, 12]

	err := Validate(cfg)
	var validationErr *ValidationError
	if !errors.As(err, &validationErr) {
		t.Fatalf("expected ValidationError, got %v", err)
	}
	found := false
	for _, v := range validationErr.Violations {
		if v.Code == "ILLEGAL_SCALE" && v.Path == "body.minRem" {
			found = true
		}
	}
	if !found {
		t.Fatalf("expected ILLEGAL_SCALE on body.minRem, got %+v", validationErr.Violations)
	}
}

func TestNonFiniteScaleBlocksSave(t *testing.T) {
	cfg := DefaultConfig("exp-1")
	cfg.Heading.MaxRem = math.NaN()
	var validationErr *ValidationError
	if !errors.As(Validate(cfg), &validationErr) {
		t.Fatal("NaN must be rejected as an illegal scale")
	}
}

func TestInvertedViewportIntervalRejected(t *testing.T) {
	cfg := DefaultConfig("exp-1")
	cfg.VPMinRem, cfg.VPMaxRem = cfg.VPMaxRem, cfg.VPMinRem
	var validationErr *ValidationError
	if !errors.As(Validate(cfg), &validationErr) {
		t.Fatal("inverted viewport interval must be rejected")
	}
}

func TestZoomOverflowBlocksSave(t *testing.T) {
	cfg := DefaultConfig("exp-1")
	// A huge caption cannot fit on the smallest viewport at 200% zoom.
	cfg.Heading.MinRem, cfg.Heading.MaxRem = 10, 10
	cfg.Body.MinRem, cfg.Body.MaxRem = 6, 6
	cfg.Caption.MinRem, cfg.Caption.MaxRem = 3, 3

	err := Validate(cfg)
	var validationErr *ValidationError
	if !errors.As(err, &validationErr) {
		t.Fatalf("expected validation error for zoom overflow, got %v", err)
	}
	sawOverflow := false
	for _, v := range validationErr.Violations {
		if v.Code == "ZOOM_OVERFLOW" {
			sawOverflow = true
		}
	}
	if !sawOverflow {
		t.Fatalf("expected ZOOM_OVERFLOW, got %+v", validationErr.Violations)
	}
}

func TestLineTooLongAtZoomBlocksSave(t *testing.T) {
	cfg := DefaultConfig("exp-1")
	// Tiny body text yields an overly long line on the widest viewport.
	cfg.Heading.MinRem, cfg.Heading.MaxRem = 0.9, 0.9
	cfg.Body.MinRem, cfg.Body.MaxRem = 0.75, 0.75
	cfg.Caption.MinRem, cfg.Caption.MaxRem = 0.6, 0.6

	var validationErr *ValidationError
	if !errors.As(Validate(cfg), &validationErr) {
		t.Fatal("overly long line at 200% zoom must block the save")
	}
	sawLineWidth := false
	for _, v := range validationErr.Violations {
		if v.Code == "ZOOM_LINE_WIDTH" {
			sawLineWidth = true
		}
	}
	if !sawLineWidth {
		t.Fatalf("expected ZOOM_LINE_WIDTH, got %+v", validationErr.Violations)
	}
}

func TestRoleOrderEnforced(t *testing.T) {
	cfg := DefaultConfig("exp-1")
	cfg.Body.MaxRem = cfg.Heading.MaxRem + 1
	var validationErr *ValidationError
	if !errors.As(Validate(cfg), &validationErr) {
		t.Fatal("heading >= body >= caption ordering must be enforced")
	}
}

func TestFluidRemClampsAtEndpoints(t *testing.T) {
	s := Scale{MinRem: 1, MaxRem: 3}
	if got := FluidRem(s, 22.5, 22.5, 90); got != 1 {
		t.Fatalf("min viewport should clamp to min size, got %v", got)
	}
	if got := FluidRem(s, 90, 22.5, 90); got != 3 {
		t.Fatalf("max viewport should clamp to max size, got %v", got)
	}
	mid := FluidRem(s, 56.25, 22.5, 90)
	if math.Abs(mid-2) > 0.001 {
		t.Fatalf("midpoint should interpolate to 2, got %v", mid)
	}
}
