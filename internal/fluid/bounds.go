package fluid

// Bounds for every saveable dimension. Anything outside these intervals is
// an illegal scale and the save is blocked.
const (
	minVPRem       = 12.0  // 192px smallest supported viewport
	maxVPRem       = 125.0 // 2000px largest supported viewport
	minContentRem  = 15.0
	maxContentRem  = 100.0
	minScaleRem    = 0.5
	maxScaleRem    = 12.0
	minZoomScale   = 2.0 // 200% text zoom check
	maxLinePadding = 2.0 // 1rem page padding on each side
)

// roleCPL bounds the readable line width (characters per line) at 200%
// text zoom. Exceeding maxCPL blocks the save.
var roleCPL = map[Role]struct{ min, max float64 }{
	RoleHeading: {min: 8, max: 40},
	RoleBody:    {min: 20, max: 75},
	RoleCaption: {min: 10, max: 60},
}

// average advance width as a fraction of font size.
const (
	latinAdvance   = 0.5
	cjkAdvance     = 1.0
	longLatinToken = 12 // longest representative unbreakable Latin token
	cjkTokenChars  = 5  // longest unbreakable CJK run in the samples
)

// sampleText is the representative content used for the headless checks.
var sampleText = map[Role]string{
	RoleHeading: "流体字号比例实验 Fluid Typography Lab",
	RoleBody: "The quick brown fox jumps over the lazy dog while the " +
		"responsiveness token keeps flowing across the viewport. " +
		"流体字号会随视口平滑缩放并保持可读行宽。",
	RoleCaption: "注释文字用于说明比例来源与测量口径，cap tion note.",
}
