package server

import (
	"sync"

	"focusoutline/internal/theme"
)

// ThemeStore holds the single published theme document. Commit is atomic:
// validation runs on the candidate first and the stored pointer is swapped
// only after every field is valid, so a failed import can never leave a
// half-applied theme.
type ThemeStore struct {
	mu      sync.RWMutex
	current *theme.Theme
}

// NewThemeStore seeds the baseline theme.
func NewThemeStore(initial *theme.Theme) *ThemeStore {
	return &ThemeStore{current: cloneTheme(initial)}
}

// Get returns a defensive copy of the published theme.
func (s *ThemeStore) Get() *theme.Theme {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneTheme(s.current)
}

// Commit validates candidate and replaces the stored theme only on success.
// On failure it returns field errors and the old theme remains untouched.
func (s *ThemeStore) Commit(candidate *theme.Theme) (*theme.Theme, []theme.FieldError) {
	if errs := theme.Validate(candidate); len(errs) > 0 {
		return s.Get(), errs
	}
	s.mu.Lock()
	s.current = cloneTheme(candidate)
	s.mu.Unlock()
	return s.Get(), nil
}

func cloneTheme(t *theme.Theme) *theme.Theme {
	if t == nil {
		return nil
	}
	cp := &theme.Theme{Schema: t.Schema, Version: t.Version, Updated: t.Updated, Outlines: map[theme.Mode]theme.Outline{}}
	for mode, o := range t.Outlines {
		cp.Outlines[mode] = o
	}
	return cp
}
