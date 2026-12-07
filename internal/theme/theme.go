// Package theme defines the focus-outline theme document, its validation and
// the accessibility math shared by the HTTP mock and the recovery ledger.
package theme

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
)

// SchemaVersion is the only theme document shape accepted by import/publish.
const SchemaVersion = "focus-outline-theme/v1"

// Mode identifies one of the three compared environments.
type Mode string

const (
	ModeLight Mode = "light"
	ModeDark  Mode = "dark"
	ModeHC    Mode = "hc"
)

// AllModes is the fixed comparison order shown in the editor.
var AllModes = []Mode{ModeLight, ModeDark, ModeHC}

// Outline is the editable focus-ring token set for one environment.
type Outline struct {
	Color  string `json:"color"`
	Width  int    `json:"width"`
	Style  string `json:"style"`
	Offset int    `json:"offset"`
}

// Theme is the atomic document stored by the mock server. Version is the
// published source version; drafts never mutate the stored document.
type Theme struct {
	Schema   string           `json:"schema"`
	Version  int              `json:"version"`
	Updated  string           `json:"updatedAt,omitempty"`
	Outlines map[Mode]Outline `json:"outlines"`
}

// Palette describes the surface colors used for visibility math in a mode.
type Palette struct {
	ID          Mode   `json:"id"`
	Label       string `json:"label"`
	Surface     string `json:"surface"`
	Panel       string `json:"panel"`
	Text        string `json:"text"`
	Border      string `json:"border"`
	SystemRules bool   `json:"systemRules"`
}

// Palettes returns the three compared environments. The HC palette is the
// authored high-contrast fallback; under forced-colors the browser system
// rules win and the UI says so explicitly.
func Palettes() map[Mode]Palette {
	return map[Mode]Palette{
		ModeLight: {ID: ModeLight, Label: "浅色", Surface: "#ffffff", Panel: "#f6f8fa", Text: "#1f2328", Border: "#d0d7de", SystemRules: false},
		ModeDark:  {ID: ModeDark, Label: "深色", Surface: "#0d1117", Panel: "#161b22", Text: "#e6edf3", Border: "#30363d", SystemRules: false},
		ModeHC:    {ID: ModeHC, Label: "高对比度", Surface: "#000000", Panel: "#000000", Text: "#ffffff", Border: "#ffffff", SystemRules: true},
	}
}

// Default returns the baseline theme shipped with the editor.
func Default() *Theme {
	return &Theme{
		Schema:  SchemaVersion,
		Version: 1,
		Outlines: map[Mode]Outline{
			ModeLight: {Color: "#0969da", Width: 3, Style: "solid", Offset: 2},
			ModeDark:  {Color: "#58a6ff", Width: 3, Style: "solid", Offset: 2},
			ModeHC:    {Color: "#ffe500", Width: 3, Style: "solid", Offset: 2},
		},
	}
}

var (
	hex3  = regexp.MustCompile(`^#([0-9a-fA-F]{3})$`)
	hex6  = regexp.MustCompile(`^#([0-9a-fA-F]{6})$`)
	rgbRe = regexp.MustCompile(`^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([0-9.]+)\s*)?\)$`)
)

// RGB is an sRGB color with channels in 0..255 and Alpha in 0..1.
type RGB struct {
	R     float64
	G     float64
	B     float64
	Alpha float64
}

// ParseColor accepts #rgb, #rrggbb and rgb()/rgba().
func ParseColor(input string) (RGB, error) {
	s := strings.TrimSpace(input)
	if m := hex6.FindStringSubmatch(s); m != nil {
		n, _ := strconv.ParseInt(m[1], 16, 64)
		return RGB{float64(n >> 16 & 255), float64(n >> 8 & 255), float64(n & 255), 1}, nil
	}
	if m := hex3.FindStringSubmatch(s); m != nil {
		h := m[1]
		expand := string(h[0]) + string(h[0]) + string(h[1]) + string(h[1]) + string(h[2]) + string(h[2])
		n, _ := strconv.ParseInt(expand, 16, 64)
		return RGB{float64(n >> 16 & 255), float64(n >> 8 & 255), float64(n & 255), 1}, nil
	}
	if m := rgbRe.FindStringSubmatch(strings.ToLower(s)); m != nil {
		r, _ := strconv.Atoi(m[1])
		g, _ := strconv.Atoi(m[2])
		b, _ := strconv.Atoi(m[3])
		if r > 255 || g > 255 || b > 255 {
			return RGB{}, fmt.Errorf("颜色通道超出 0..255：%q", input)
		}
		a := 1.0
		if m[4] != "" {
			a, _ = strconv.ParseFloat(m[4], 64)
			if a < 0 || a > 1 {
				return RGB{}, fmt.Errorf("alpha 超出 0..1：%q", input)
			}
		}
		return RGB{float64(r), float64(g), float64(b), a}, nil
	}
	return RGB{}, fmt.Errorf("不支持的颜色格式：%q（支持 #rrggbb / rgb()）", input)
}

// ValidStyles is the accepted outline-style token set.
var ValidStyles = map[string]bool{"solid": true, "dashed": true, "dotted": true, "double": true}

// FieldError describes one rejected import field with a stable coordinate.
type FieldError struct {
	Field      string `json:"field"`
	Code       string `json:"code"`
	Message    string `json:"message"`
	Coordinate string `json:"coordinate"`
}

// Validate checks a candidate document without mutating the stored theme.
// It returns all field problems so an import can fail atomically with reasons.
func Validate(t *Theme) []FieldError {
	var errs []FieldError
	if t == nil {
		return []FieldError{{Field: "document", Code: "EMPTY_THEME", Message: "主题为空", Coordinate: "theme/document"}}
	}
	if t.Schema != SchemaVersion {
		errs = append(errs, FieldError{Field: "schema", Code: "BAD_SCHEMA", Message: fmt.Sprintf("schema 必须是 %s", SchemaVersion), Coordinate: "theme/schema"})
	}
	if t.Version < 1 {
		errs = append(errs, FieldError{Field: "version", Code: "BAD_VERSION", Message: "version 必须是正整数", Coordinate: "theme/version"})
	}
	if len(t.Outlines) == 0 {
		errs = append(errs, FieldError{Field: "outlines", Code: "MISSING_MODES", Message: "缺少 outlines 三环境配置", Coordinate: "theme/outlines"})
		return errs
	}
	for _, mode := range AllModes {
		o, ok := t.Outlines[mode]
		coord := "theme/outlines/" + string(mode)
		if !ok {
			errs = append(errs, FieldError{Field: "outlines." + string(mode), Code: "MISSING_MODE", Message: "缺少环境 " + string(mode), Coordinate: coord})
			continue
		}
		if _, err := ParseColor(o.Color); err != nil {
			errs = append(errs, FieldError{Field: "outlines." + string(mode) + ".color", Code: "BAD_COLOR", Message: err.Error(), Coordinate: coord + "/color"})
		}
		if o.Width < 1 || o.Width > 8 {
			errs = append(errs, FieldError{Field: "outlines." + string(mode) + ".width", Code: "BAD_WIDTH", Message: "轮廓宽度必须在 1..8 px", Coordinate: coord + "/width"})
		}
		if !ValidStyles[o.Style] {
			errs = append(errs, FieldError{Field: "outlines." + string(mode) + ".style", Code: "BAD_STYLE", Message: "样式必须是 solid/dashed/dotted/double", Coordinate: coord + "/style"})
		}
		if o.Offset < 0 || o.Offset > 8 {
			errs = append(errs, FieldError{Field: "outlines." + string(mode) + ".offset", Code: "BAD_OFFSET", Message: "偏移必须在 0..8 px", Coordinate: coord + "/offset"})
		}
	}
	return errs
}

// Clamp is a small helper for metric math.
func Clamp(v, lo, hi float64) float64 { return math.Max(lo, math.Min(hi, v)) }
