// Package paneldata contains the multi-panel workspace domain and its in-memory
// data service. No response fields are stored globally: handlers attach the
// current request's id and scope when they encode an envelope.
package paneldata

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

const APIVersion = "workspace.panels.v1"

var (
	ErrInvalidScope   = errors.New("paneldata: invalid scope")
	ErrRevisionGone   = errors.New("paneldata: revision conflict")
	ErrSessionMissing = errors.New("paneldata: session not found")
	ErrStaleAttempt   = errors.New("paneldata: stale or closed attempt")
)

var panelOrder = []string{"sources", "outline", "canvas", "inspector", "activity"}

var allowed = map[string]map[string]bool{
	"device":     {"desktop": true, "tablet": true, "phone": true},
	"taskMode":   {"authoring": true, "review": true, "debug": true},
	"breakpoint": {"compact": true, "medium": true, "wide": true},
	"direction":  {"horizontal": true, "vertical": true},
	"preset":     {"balanced": true, "canvas": true, "inspect": true},
}

// Scope is the complete address of a remembered layout.
type Scope struct {
	Device     string `json:"device"`
	TaskMode   string `json:"taskMode"`
	Breakpoint string `json:"breakpoint"`
}

func (s Scope) Validate() error {
	fields := map[string]string{
		"device": s.Device, "taskMode": s.TaskMode, "breakpoint": s.Breakpoint,
	}
	for field, value := range fields {
		if !allowed[field][strings.TrimSpace(value)] {
			return fmt.Errorf("%w: %s=%q", ErrInvalidScope, field, value)
		}
	}
	return nil
}

func (s Scope) ProfileKey() string {
	return s.Device + "/" + s.TaskMode + "/" + s.Breakpoint
}

// PanelState is deliberately independent from the DOM. A collapsed panel
// retains Size and Scroll so it can be expanded exactly where it was.
type PanelState struct {
	ID        string  `json:"id"`
	Size      int     `json:"size"`
	Collapsed bool    `json:"collapsed"`
	Scroll    float64 `json:"scroll"`
}

// LayoutDocument is the value a client may optimistically save.
type LayoutDocument struct {
	Panels      map[string]PanelState `json:"panels"`
	Direction   string                `json:"direction"`
	Preset      string                `json:"preset"`
	ActivePanel string                `json:"activePanel"`
	Focus       string                `json:"focus"`
	Filter      string                `json:"filter"`
}

type LayoutRecord struct {
	RequestID  string         `json:"requestId,omitempty"`
	Scope      Scope          `json:"scope"`
	ProfileKey string         `json:"profileKey"`
	Revision   int64          `json:"revision"`
	Layout     LayoutDocument `json:"layout"`
	UpdatedAt  time.Time      `json:"updatedAt"`
	Persisted  bool           `json:"persisted"`
}

// ConflictError carries both sides of an optimistic-lock failure. Handlers
// expose the current layout and the rejected draft so a client never has to
// silently choose a winner.
type ConflictError struct {
	ProfileKey string         `json:"profileKey"`
	Expected   int64          `json:"expectedRevision"`
	Current    LayoutRecord   `json:"current"`
	Attempted  LayoutDocument `json:"attemptedLayout"`
}

func (e *ConflictError) Error() string {
	return fmt.Sprintf("paneldata: layout revision conflict for %s (expected %d, current %d)",
		e.ProfileKey, e.Expected, e.Current.Revision)
}

func (e *ConflictError) Is(target error) bool { return target == ErrRevisionGone }

func DefaultLayout(scope Scope, filter string) LayoutDocument {
	sizes := map[string]int{
		"sources": 236, "outline": 244, "canvas": 620, "inspector": 328, "activity": 280,
	}
	panels := make(map[string]PanelState, len(panelOrder))
	for _, id := range panelOrder {
		panels[id] = PanelState{ID: id, Size: sizes[id]}
	}
	return LayoutDocument{
		Panels: panels, Direction: "horizontal", Preset: "balanced",
		ActivePanel: "canvas", Focus: "canvas-heading", Filter: filter,
	}
}

func CloneLayout(in LayoutDocument) LayoutDocument {
	out := in
	out.Panels = make(map[string]PanelState, len(in.Panels))
	for id, panel := range in.Panels {
		out.Panels[id] = panel
	}
	return out
}

func NormalizeLayout(scope Scope, in LayoutDocument) (LayoutDocument, error) {
	if !allowed["direction"][in.Direction] {
		return LayoutDocument{}, fmt.Errorf("%w: direction=%q", ErrInvalidScope, in.Direction)
	}
	if !allowed["preset"][in.Preset] {
		return LayoutDocument{}, fmt.Errorf("%w: preset=%q", ErrInvalidScope, in.Preset)
	}
	if in.ActivePanel == "" || !isPanel(in.ActivePanel) {
		return LayoutDocument{}, fmt.Errorf("%w: activePanel=%q", ErrInvalidScope, in.ActivePanel)
	}
	if in.Panels == nil {
		return LayoutDocument{}, fmt.Errorf("%w: panels are required", ErrInvalidScope)
	}
	out := CloneLayout(in)
	for _, id := range panelOrder {
		panel, ok := out.Panels[id]
		if !ok || panel.ID != id {
			return LayoutDocument{}, fmt.Errorf("%w: panel %q missing or mismatched", ErrInvalidScope, id)
		}
		if panel.Size < 140 || panel.Size > 1600 {
			return LayoutDocument{}, fmt.Errorf("%w: panel %q size=%d", ErrInvalidScope, id, panel.Size)
		}
		if panel.Scroll < 0 {
			panel.Scroll = 0
		}
		out.Panels[id] = panel
	}
	_ = scope
	return out, nil
}

func isPanel(id string) bool {
	for _, candidate := range panelOrder {
		if candidate == id {
			return true
		}
	}
	return false
}
