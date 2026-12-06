package theme

import (
	"sort"
	"strings"
)

// Stylesheet renders a merged theme to CSS. The output contains only:
//   - :root custom property declarations, and
//   - demo-app::part(<part>) selectors (optionally with a pseudo-class state).
//
// No descendant or internal-node selectors are emitted, so switching themes can
// never reach elements whose part was not explicitly exported.
func Stylesheet(merged Theme) string {
	var b strings.Builder

	b.WriteString(":root {\n")
	props := make([]string, 0, len(merged.CustomProps))
	for prop := range merged.CustomProps {
		props = append(props, prop)
	}
	sort.Strings(props)
	for _, prop := range props {
		b.WriteString("  " + prop + ": " + merged.CustomProps[prop] + ";\n")
	}
	b.WriteString("}\n")

	keys := make([]string, 0, len(merged.PartStyles))
	for key := range merged.PartStyles {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		part, state := splitPartKey(key)
		selector := "demo-app::part(" + part + ")"
		if state != "" {
			selector += ":" + state
		}
		b.WriteString(selector + " {\n")
		decls := merged.PartStyles[key]
		declProps := make([]string, 0, len(decls))
		for prop := range decls {
			declProps = append(declProps, prop)
		}
		sort.Strings(declProps)
		for _, prop := range declProps {
			b.WriteString("  " + prop + ": " + decls[prop] + ";\n")
		}
		b.WriteString("}\n")
	}
	return b.String()
}
