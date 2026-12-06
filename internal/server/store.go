package server

import (
	"sync"

	"themedev/internal/theme"
)

// Store holds the currently active theme behind a mutex. Import semantics are
// atomic: a failing or invalid import never touches the stored theme, so the
// old theme survives every failed attempt.
type Store struct {
	mu     sync.RWMutex
	active theme.Theme
}

func NewStore() *Store {
	return &Store{active: theme.DefaultTheme()}
}

// Current returns a deep copy so callers cannot mutate protected state.
func (s *Store) Current() theme.Theme {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return theme.Clone(s.active)
}

// Replace only commits when validation succeeds. The returned issues explain
// the rejection and the previous theme is left untouched on failure.
func (s *Store) Replace(next theme.Theme) []theme.Issue {
	issues := theme.Validate(next)
	if len(issues) != 0 {
		return issues
	}
	merged := theme.Merge(next)
	s.mu.Lock()
	s.active = merged
	s.mu.Unlock()
	return nil
}

// PresetTheme returns one of the built-in demo presets without storing it.
func PresetTheme(name string) (theme.Theme, bool) {
	switch name {
	case "default":
		return theme.DefaultTheme(), true
	case "sunset":
		return theme.Theme{
			Name: "sunset",
			CustomProps: map[string]string{
				"--accent":        "#ea580c",
				"--accent-strong": "#c2410c",
				"--surface":       "#fff7ed",
				"--text":          "#431407",
			},
		}, true
	case "forest":
		return theme.Theme{
			Name: "forest",
			CustomProps: map[string]string{
				"--accent":        "#16a34a",
				"--accent-strong": "#15803d",
				"--surface":       "#f0fdf4",
				"--text":          "#14532d",
			},
			PartStyles: map[string]map[string]string{
				"button:hover": {"background-color": "#15803d"},
			},
		}, true
	default:
		return theme.Theme{}, false
	}
}
