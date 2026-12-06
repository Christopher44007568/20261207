package theme

// Clone returns a deep copy so callers can mutate a theme without sharing maps.
func Clone(in Theme) Theme {
	out := Theme{Name: in.Name, PartStyles: map[string]map[string]string{}, CustomProps: map[string]string{}}
	for key, rule := range in.PartStyles {
		copied := make(map[string]string, len(rule))
		for prop, value := range rule {
			copied[prop] = value
		}
		out.PartStyles[key] = copied
	}
	for prop, value := range in.CustomProps {
		out.CustomProps[prop] = value
	}
	return out
}

// Merge overlays a validated theme on top of the default theme. Every entry
// absent from the overlay keeps the component default value, which is how
// unsupported or untouched styles fall back to component defaults.
func Merge(overlay Theme) Theme {
	merged := Clone(DefaultTheme())
	if overlay.Name != "" {
		merged.Name = overlay.Name
	}
	for key, rule := range overlay.PartStyles {
		if _, ok := merged.PartStyles[key]; !ok {
			merged.PartStyles[key] = map[string]string{}
		}
		for prop, value := range rule {
			merged.PartStyles[key][prop] = value
		}
	}
	for prop, value := range overlay.CustomProps {
		merged.CustomProps[prop] = value
	}
	return merged
}
