package theme

import (
	"regexp"
	"strings"
)

var (
	hexColor     = regexp.MustCompile(`^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$`)
	varReference = regexp.MustCompile(`^var\(--[a-z0-9-]+(?:,\s*(?:#[0-9a-fA-F]{3,6}|[a-z]+))?\)$`)
	lengthValue  = regexp.MustCompile(`^(?:0|0?\.\d+|\d+(?:\.\d+)?)(?:px|em|rem|%)$`)
	paddingValue = regexp.MustCompile(`^(?:0|0?\.\d+|\d+(?:\.\d+)?(?:px|em|rem))(?:\s+(?:0|0?\.\d+|\d+(?:\.\d+)?(?:px|em|rem))){0,3}$`)
	declBlocker  = regexp.MustCompile(`[;{}]`)
	customNameRE = regexp.MustCompile(`^--[a-z0-9-]+$`)
)

// Validate returns every issue found in the supplied theme. It is purely
// functional and never mutates its argument. An empty result means the theme
// only touches exposed parts and allow-listed custom properties.
func Validate(theme Theme) []Issue {
	issues := make([]Issue, 0)
	if strings.TrimSpace(theme.Name) == "" {
		issues = append(issues, Issue{Path: "name", Code: "required", Message: "theme name is required"})
	}

	for key, rule := range theme.PartStyles {
		part, state := splitPartKey(key)
		allowedStates, ok := Parts[part]
		if !ok {
			issues = append(issues, Issue{
				Path: "partStyles." + key, Code: "part_not_exposed",
				Message: "part is not exposed by any component and cannot be overridden",
			})
			continue
		}
		if !contains(allowedStates, state) {
			issues = append(issues, Issue{
				Path: "partStyles." + key, Code: "state_not_supported",
				Message: "the exposed part does not support this state",
			})
			continue
		}
		for prop, value := range rule {
			path := "partStyles." + key + "." + prop
			if !contains(PartProps, prop) {
				issues = append(issues, Issue{
					Path: path, Code: "property_not_allowed",
					Message: "CSS property is not in the allow-list for exposed parts",
				})
				continue
			}
			if !validDeclaration(prop, value) {
				issues = append(issues, Issue{
					Path: path, Code: "value_invalid",
					Message: "value must be an allow-listed color, length, padding or var() reference",
				})
			}
		}
	}

	for prop, value := range theme.CustomProps {
		path := "customProps." + prop
		if !customNameRE.MatchString(prop) || !contains(CustomProps, prop) {
			issues = append(issues, Issue{
				Path: path, Code: "custom_property_not_exposed",
				Message: "only custom properties consumed by components may be set",
			})
			continue
		}
		if !validCustomValue(prop, value) {
			issues = append(issues, Issue{
				Path: path, Code: "value_invalid",
				Message: "custom property value failed allow-list validation",
			})
		}
	}
	return issues
}

func splitPartKey(key string) (part, state string) {
	if idx := strings.Index(key, ":"); idx >= 0 {
		return key[:idx], key[idx+1:]
	}
	return key, ""
}

func validDeclaration(prop, value string) bool {
	value = strings.TrimSpace(value)
	if value == "" || declBlocker.MatchString(value) {
		return false
	}
	if varReference.MatchString(value) {
		return true
	}
	switch prop {
	case "background-color", "border-color", "color":
		return hexColor.MatchString(value)
	case "border-radius":
		return lengthValue.MatchString(value)
	case "padding":
		return paddingValue.MatchString(value)
	default:
		return false
	}
}

func validCustomValue(prop, value string) bool {
	value = strings.TrimSpace(value)
	if value == "" || declBlocker.MatchString(value) {
		return false
	}
	if strings.HasSuffix(prop, "radius") || prop == "--gap" {
		return lengthValue.MatchString(value)
	}
	return hexColor.MatchString(value)
}
