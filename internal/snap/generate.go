package snap

import (
	"fmt"
	"strings"
)

const (
	SchemaV1 = "snap-boundaries/v1"
	SchemaV2 = "snap-boundaries/v2"
)

// SupportedVersions lists every schema the stub can emit.
func SupportedVersions() []string {
	return []string{"v1", "v2"}
}

func normalizeLayout(cfg LayoutConfig) (LayoutConfig, error) {
	def := DefaultLayout()
	if cfg.Count == 0 {
		cfg.Count = def.Count
	}
	if cfg.ContainerWidth == 0 {
		cfg.ContainerWidth = def.ContainerWidth
	}
	if cfg.ItemWidth == 0 {
		cfg.ItemWidth = def.ItemWidth
	}
	if cfg.ScrollPadding == 0 {
		cfg.ScrollPadding = def.ScrollPadding
	}
	if cfg.ScrollMargin == 0 {
		cfg.ScrollMargin = def.ScrollMargin
	}
	if cfg.Count < 1 || cfg.Count > 500 {
		return cfg, fmt.Errorf("count must be in [1,500], got %d", cfg.Count)
	}
	if cfg.ItemWidth <= 0 || cfg.ContainerWidth <= 0 || cfg.Gap < 0 {
		return cfg, fmt.Errorf("width must be positive and gap non-negative")
	}
	if cfg.ScrollPadding < 0 || cfg.ScrollMargin < 0 {
		return cfg, fmt.Errorf("scroll padding/margin must be non-negative")
	}
	if cfg.ScrollPadding+cfg.ScrollMargin >= cfg.ItemWidth {
		return cfg, fmt.Errorf("padding+margin must stay below item width")
	}
	return cfg, nil
}

// BuildChapters lays chapters out left to right with a constant gap.
// Heights alternate so resize recomputation has something to act on.
func BuildChapters(cfg LayoutConfig) ([]ChapterSpec, error) {
	cfg, err := normalizeLayout(cfg)
	if err != nil {
		return nil, err
	}
	chapters := make([]ChapterSpec, 0, cfg.Count)
	for i := 0; i < cfg.Count; i++ {
		x := i * (cfg.ItemWidth + cfg.Gap)
		height := 220
		if i%3 == 1 {
			height = 260
		}
		if i%5 == 4 {
			height = 180
		}
		chapters = append(chapters, ChapterSpec{
			ID:       chapterID(i),
			Index:    i,
			Title:    fmt.Sprintf("第 %d 章", i+1),
			OffsetX:  x,
			Width:    cfg.ItemWidth,
			Height:   height,
			Snapable: true,
		})
	}
	return chapters, nil
}

func chapterID(index int) string {
	return fmt.Sprintf("ch-%02d", index+1)
}

// SnapStartX mirrors the browser geometry for scroll-snap-align: start:
// scrollLeft = offsetLeft - scroll-margin-left - container scroll-padding-left.
func SnapStartX(ch ChapterSpec, scrollPadding, scrollMargin int) int {
	x := ch.OffsetX - scrollMargin - scrollPadding
	if x < 0 {
		return 0
	}
	return x
}

// BuildV2 produces margin/padding-aware targets plus the element boxes.
func BuildV2(cfg LayoutConfig) (*ResponseV2, error) {
	chapters, err := BuildChapters(cfg)
	if err != nil {
		return nil, err
	}
	cfg, _ = normalizeLayout(cfg)
	targets := make([]TargetV2, 0, len(chapters))
	for _, ch := range chapters {
		targets = append(targets, TargetV2{
			ChapterID: ch.ID,
			Index:     ch.Index,
			X:         SnapStartX(ch, cfg.ScrollPadding, cfg.ScrollMargin),
			Left:      ch.OffsetX,
			Right:     ch.OffsetX + ch.Width,
			Height:    ch.Height,
		})
	}
	return &ResponseV2{
		Schema:        SchemaV2,
		Version:       "v2",
		ScrollPadding: cfg.ScrollPadding,
		ScrollMargin:  cfg.ScrollMargin,
		Chapters:      chapters,
		Targets:       targets,
	}, nil
}

// BuildV1 reproduces the legacy response: border boxes only, no snap targets.
func BuildV1(cfg LayoutConfig) (*ResponseV1, error) {
	chapters, err := BuildChapters(cfg)
	if err != nil {
		return nil, err
	}
	boundaries := make([]BoundaryV1, 0, len(chapters))
	for _, ch := range chapters {
		boundaries = append(boundaries, BoundaryV1{
			ChapterID: ch.ID,
			Index:     ch.Index,
			StartX:    ch.OffsetX,
			EndX:      ch.OffsetX + ch.Width,
			Top:       0,
			Bottom:    ch.Height,
		})
	}
	return &ResponseV1{
		Schema:     SchemaV1,
		Version:    "v1",
		Boundaries: boundaries,
	}, nil
}

// ParseVersion accepts v1/v2 case-insensitively and rejects unknown values.
func ParseVersion(raw string) (string, error) {
	v := strings.ToLower(strings.TrimSpace(raw))
	switch v {
	case "", "v2":
		return "v2", nil
	case "v1":
		return "v1", nil
	default:
		return "", fmt.Errorf("unsupported schema version %q", raw)
	}
}
