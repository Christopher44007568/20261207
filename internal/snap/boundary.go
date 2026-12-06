// Package snap generates the boundary fixtures served by the local Go stub.
//
// Two schema versions are kept side by side so the editor can prove that
// boundary data is interpreted per-version rather than assumed stable.
package snap

// ChapterSpec describes one horizontal chapter as laid out by the stub.
type ChapterSpec struct {
	ID       string `json:"id"`
	Index    int    `json:"index"`
	Title    string `json:"title"`
	OffsetX  int    `json:"offsetX"`
	Width    int    `json:"width"`
	Height   int    `json:"height"`
	Snapable bool   `json:"snapable"`
}

// LayoutConfig controls the deterministic fixture layout.
type LayoutConfig struct {
	Count          int `json:"count"`
	ContainerWidth int `json:"containerWidth"`
	ItemWidth      int `json:"itemWidth"`
	Gap            int `json:"gap"`
	ScrollPadding  int `json:"scrollPadding"`
	ScrollMargin   int `json:"scrollMargin"`
}

// DefaultLayout returns the fixture used when the caller omits parameters.
func DefaultLayout() LayoutConfig {
	return LayoutConfig{
		Count:          12,
		ContainerWidth: 820,
		ItemWidth:      320,
		Gap:            24,
		ScrollPadding:  24,
		ScrollMargin:   8,
	}
}

// TargetV2 is the margin/padding-aware snap point introduced in schema v2.
type TargetV2 struct {
	ChapterID string `json:"chapterId"`
	Index     int    `json:"index"`
	// X is the scrollLeft that aligns the chapter under the snap rule.
	X int `json:"x"`
	// Left/Right/Height describe the chapter's actual element border box.
	Left   int `json:"left"`
	Right  int `json:"right"`
	Height int `json:"height"`
}

// ResponseV2 is returned for schema=v2.
type ResponseV2 struct {
	Schema        string        `json:"schema"`
	Version       string        `json:"version"`
	ScrollPadding int           `json:"scrollPadding"`
	ScrollMargin  int           `json:"scrollMargin"`
	Chapters      []ChapterSpec `json:"chapters"`
	Targets       []TargetV2    `json:"targets"`
}

// BoundaryV1 is the legacy entry: only the element's border box was emitted.
type BoundaryV1 struct {
	ChapterID string `json:"chapter_id"`
	Index     int    `json:"index"`
	StartX    int    `json:"start_x"`
	EndX      int    `json:"end_x"`
	Top       int    `json:"top"`
	Bottom    int    `json:"bottom"`
}

// ResponseV1 is returned for schema=v1.
type ResponseV1 struct {
	Schema     string       `json:"schema"`
	Version    string       `json:"version"`
	Boundaries []BoundaryV1 `json:"boundaries"`
}
