package theme

import "math"

// Luminance returns the WCAG 2.1 relative luminance of an sRGB color.
func Luminance(c RGB) float64 {
	chanLin := func(v float64) float64 {
		s := v / 255
		if s <= 0.03928 {
			return s / 12.92
		}
		return math.Pow((s+0.055)/1.055, 2.4)
	}
	return 0.2126*chanLin(c.R) + 0.7152*chanLin(c.G) + 0.0722*chanLin(c.B)
}

// CompositeOver blends fg over bg using fg.Alpha.
func CompositeOver(fg, bg RGB) RGB {
	a := Clamp(fg.Alpha, 0, 1)
	return RGB{
		R:     fg.R*a + bg.R*(1-a),
		G:     fg.G*a + bg.G*(1-a),
		B:     fg.B*a + bg.B*(1-a),
		Alpha: 1,
	}
}

// ContrastRatio returns the WCAG contrast ratio between two CSS colors.
func ContrastRatio(a, b string) (float64, error) {
	ca, err := ParseColor(a)
	if err != nil {
		return 0, err
	}
	cb, err := ParseColor(b)
	if err != nil {
		return 0, err
	}
	if ca.Alpha < 1 {
		ca = CompositeOver(ca, cb)
	}
	la, lb := Luminance(ca), Luminance(cb)
	light, dark := math.Max(la, lb), math.Min(la, lb)
	return (light + 0.05) / (dark + 0.05), nil
}

// RatioLevel labels a ratio against the non-text contrast thresholds.
func RatioLevel(ratio float64) string {
	switch {
	case ratio >= 7:
		return "AAA"
	case ratio >= 4.5:
		return "AA"
	case ratio >= 3:
		return "UI"
	default:
		return "FAIL"
	}
}

// Visibility is the editor's visibility verdict for one outline on a surface.
type Visibility struct {
	RatioSurface float64 `json:"ratioSurface"`
	RatioControl float64 `json:"ratioControl,omitempty"`
	Level        string  `json:"level"`
	Score        int     `json:"score"`
	Pass         bool    `json:"pass"`
}

// EvaluateVisibility compares the ring color with the environment surface and
// the control's own background. A 3:1 ratio is the WCAG 1.4.11 floor for the
// boundary of a UI component; width adds a small, bounded legibility bonus.
func EvaluateVisibility(outlineColor, surface, controlBg string, width int) (Visibility, error) {
	rs, err := ContrastRatio(outlineColor, surface)
	if err != nil {
		return Visibility{}, err
	}
	rc := 0.0
	if controlBg != "" && controlBg != "transparent" {
		if v, err := ContrastRatio(outlineColor, controlBg); err == nil {
			rc = v
		}
	}
	worst := rs
	if rc > 0 && rc < worst {
		worst = rc
	}
	score := int(math.Round(Clamp(worst/6, 0, 1) * 100))
	if width >= 3 && worst >= 2.2 {
		score = int(math.Min(100, float64(score)+6))
	}
	return Visibility{
		RatioSurface: math.Round(rs*100) / 100,
		RatioControl: math.Round(rc*100) / 100,
		Level:        RatioLevel(worst),
		Score:        score,
		Pass:         worst >= 3,
	}, nil
}

// Rect is an axis-aligned rectangle in viewport coordinates.
type Rect struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

// RingRect expands a control border box by outline offset plus half the ring
// width, approximating the painted outline band.
func RingRect(border Rect, width, offset int) Rect {
	pad := float64(offset) + float64(width)/2
	return Rect{X: border.X - pad, Y: border.Y - pad, Width: border.Width + 2*pad, Height: border.Height + 2*pad}
}

func intersectArea(a, b Rect) float64 {
	w := math.Min(a.X+a.Width, b.X+b.Width) - math.Max(a.X, b.X)
	h := math.Min(a.Y+a.Height, b.Y+b.Height) - math.Max(a.Y, b.Y)
	if w <= 0 || h <= 0 {
		return 0
	}
	return w * h
}

// ClipFraction returns the share of ring area outside a clipping ancestor.
func ClipFraction(ring, clip Rect) float64 {
	area := ring.Width * ring.Height
	if area <= 0 {
		return 0
	}
	inside := intersectArea(ring, clip)
	return Clamp((area-inside)/area, 0, 1)
}

// CoveredFraction returns the largest share of the ring covered by any
// blocker rectangle (overlapping floating bars, badges, stacking neighbors).
func CoveredFraction(ring Rect, blockers []Rect) float64 {
	area := ring.Width * ring.Height
	if area <= 0 {
		return 0
	}
	covered := 0.0
	for _, b := range blockers {
		covered = math.Max(covered, intersectArea(ring, b)/area)
	}
	return Clamp(covered, 0, 1)
}

// OcclusionReport is the geometry verdict for one focused control.
type OcclusionReport struct {
	ClippedFraction float64 `json:"clippedFraction"`
	CoveredFraction float64 `json:"coveredFraction"`
	Occluded        bool    `json:"occluded"`
	Severity        string  `json:"severity"`
}

// MeasureOcclusion combines clipping and overlap into a verdict. Fractions are
// 0..1; anything above 0.08 is reported as occluded.
func MeasureOcclusion(ring Rect, clip *Rect, blockers []Rect) OcclusionReport {
	clipped := 0.0
	if clip != nil {
		clipped = ClipFraction(ring, *clip)
	}
	covered := CoveredFraction(ring, blockers)
	worst := math.Max(clipped, covered)
	report := OcclusionReport{ClippedFraction: math.Round(clipped*1000) / 1000, CoveredFraction: math.Round(covered*1000) / 1000, Occluded: worst > 0.08}
	switch {
	case worst > 0.25:
		report.Severity = "high"
	case worst > 0.08:
		report.Severity = "medium"
	default:
		report.Severity = "none"
	}
	return report
}
