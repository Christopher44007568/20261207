package theme

import (
	"strings"
	"testing"
)

func TestValidateAcceptsOnlyExposedParts(t *testing.T) {
	good := Theme{
		Name: "ok",
		PartStyles: map[string]map[string]string{
			"button:hover":          {"background-color": "#123456"},
			"popup-button:disabled": {"color": "#ffffff"},
		},
		CustomProps: map[string]string{"--accent": "#000000", "--radius": "4px"},
	}
	if issues := Validate(good); len(issues) != 0 {
		t.Fatalf("expected valid theme, got issues: %+v", issues)
	}

	bad := Theme{
		Name: "bad",
		PartStyles: map[string]map[string]string{
			// Unexposed internal node.
			"inner-input": {"color": "#000000"},
			// Exposed part but unsupported state.
			"shell:hover": {"color": "#000000"},
			// Exposed part but non-allow-listed property.
			"button": {"box-shadow": "10px 10px red"},
			// Injection attempt.
			"input": {"color": "red; } evil{rule:x"},
		},
		CustomProps: map[string]string{
			"--unknown-var": "#111111",
			"--gap":         "huge",
		},
	}
	issues := Validate(bad)
	wantCodes := map[string]bool{
		"part_not_exposed": false, "state_not_supported": false,
		"property_not_allowed": false, "value_invalid": false,
		"custom_property_not_exposed": false,
	}
	for _, issue := range issues {
		if _, ok := wantCodes[issue.Code]; ok {
			wantCodes[issue.Code] = true
		}
	}
	for code, seen := range wantCodes {
		if !seen {
			t.Fatalf("expected issue code %q in %+v", code, issues)
		}
	}
}

func TestMergeFallsBackToDefaults(t *testing.T) {
	overlay := Theme{Name: "partial", CustomProps: map[string]string{"--accent": "#abcdef"}}
	merged := Merge(overlay)

	if merged.CustomProps["--accent"] != "#abcdef" {
		t.Fatalf("overlay custom prop not applied: %#v", merged.CustomProps)
	}
	if merged.CustomProps["--surface"] != DefaultTheme().CustomProps["--surface"] {
		t.Fatal("unsupported/unset custom prop must retain the component default")
	}
	if merged.PartStyles["button"]["color"] != "#ffffff" {
		t.Fatal("unoverridden part declaration must retain the component default")
	}
}

func TestStylesheetOnlyUsesPartAndRootSelectors(t *testing.T) {
	css := Stylesheet(Merge(Theme{
		Name:       "s",
		PartStyles: map[string]map[string]string{"button:hover": {"color": "#0a0a0a"}},
	}))

	if !strings.Contains(css, ":root {") || !strings.Contains(css, "demo-app::part(button):hover") {
		t.Fatalf("generated css missing expected selectors:\n%s", css)
	}
	for _, forbidden := range []string{"::slotted", " >>> ", " inner", " * {", ":host"} {
		if strings.Contains(css, forbidden) {
			t.Fatalf("generated css must not pierce shadow boundaries; found %q in:\n%s", forbidden, css)
		}
	}
}

func TestAllDefaultStatesAndPresetsValidate(t *testing.T) {
	if issues := Validate(DefaultTheme()); len(issues) != 0 {
		t.Fatalf("default theme must validate: %+v", issues)
	}
	for _, part := range []string{"button", "input", "popup-panel", "popup-button"} {
		for _, state := range States {
			key := partStateKey(part, state)
			if state == "" {
				continue
			}
			if !contains(Parts[part], state) {
				continue
			}
			candidate := Theme{Name: "state", PartStyles: map[string]map[string]string{
				key: {"color": "#333333"},
			}}
			if issues := Validate(candidate); len(issues) != 0 {
				t.Fatalf("state rule %s must validate, got %+v", key, issues)
			}
		}
	}
}
