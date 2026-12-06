package theme

// Theme is the serializable, validated theme document exchanged between the
// editor and the request handlers. Only parts and custom properties present in
// the allow-lists below may be overridden; anything else is rejected before it
// can reach a shadow boundary.
type Theme struct {
	Name        string                       `json:"name"`
	PartStyles  map[string]map[string]string `json:"partStyles,omitempty"`
	CustomProps map[string]string            `json:"customProps,omitempty"`
}

// Issue describes a single validation failure using stable, documented fields.
type Issue struct {
	Path    string `json:"path"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

// States that may be themed. "" is the resting state.
var States = []string{"", "hover", "focus", "disabled"}

// Parts is the complete allow-list of exposed parts (component:part) and the
// states each part supports. An unlisted part can never be overridden.
var Parts = map[string][]string{
	"button":       {"", "hover", "focus", "disabled"},
	"input":        {""},
	"input-label":  {""},
	"popup-panel":  {"", "hover"},
	"popup-button": {"", "hover", "focus", "disabled"},
	"shell":        {""},
}

// PartProps lists the only CSS declarations a part rule may contain.
var PartProps = []string{
	"background-color",
	"border-color",
	"border-radius",
	"color",
	"padding",
}

// CustomProps is the allow-list of custom properties components actually read.
var CustomProps = []string{
	"--accent",
	"--accent-strong",
	"--surface",
	"--text",
	"--radius",
	"--gap",
}

// DefaultTheme is the built-in fallback. "Unsupported style falls back to the
// component default" is implemented by merging any selected theme on top of
// this document.
func DefaultTheme() Theme {
	return Theme{
		Name: "default",
		PartStyles: map[string]map[string]string{
			"button": {
				"background-color": "var(--accent)",
				"color":            "#ffffff",
				"border-color":     "var(--accent-strong)",
				"border-radius":    "var(--radius)",
				"padding":          "0.5em 1em",
			},
			"input": {
				"background-color": "var(--surface)",
				"color":            "var(--text)",
				"border-color":     "var(--accent)",
				"border-radius":    "var(--radius)",
				"padding":          "0.45em 0.6em",
			},
			"input-label": {
				"color": "var(--text)",
			},
			"popup-panel": {
				"background-color": "var(--surface)",
				"color":            "var(--text)",
				"border-color":     "var(--accent)",
				"border-radius":    "var(--radius)",
				"padding":          "var(--gap)",
			},
			"popup-button": {
				"background-color": "var(--surface)",
				"color":            "var(--text)",
				"border-color":     "var(--accent)",
				"border-radius":    "var(--radius)",
				"padding":          "0.4em 0.8em",
			},
			"shell": {
				"background-color": "var(--surface)",
				"color":            "var(--text)",
				"border-radius":    "var(--radius)",
				"padding":          "var(--gap)",
			},
		},
		CustomProps: map[string]string{
			"--accent":        "#2563eb",
			"--accent-strong": "#1d4ed8",
			"--surface":       "#ffffff",
			"--text":          "#111827",
			"--radius":        "8px",
			"--gap":           "12px",
		},
	}
}

// partStateKey renders the map key used inside Theme.PartStyles, e.g.
// "button", "popup-button:hover", "input:disabled".
func partStateKey(part, state string) string {
	if state == "" {
		return part
	}
	return part + ":" + state
}

func contains(list []string, want string) bool {
	for _, item := range list {
		if item == want {
			return true
		}
	}
	return false
}
