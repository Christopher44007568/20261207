// Package fluid implements the fluid font-size ratio experiment domain:
// scale validation, 200% text-zoom line width / overflow checks, an
// isolated per-experiment store, and the request handler version marker.
package fluid

import "fmt"

// APIVersion marks every response produced by the fluid experiment handler.
const APIVersion = "fluidlab.fluid.v2"

// Role identifies the three typographic roles in the experiment.
type Role string

const (
	RoleHeading Role = "heading"
	RoleBody    Role = "body"
	RoleCaption Role = "caption"
)

// Scale is one role's fluid font-size pair expressed in rem (root em).
type Scale struct {
	MinRem float64 `json:"minRem"`
	MaxRem float64 `json:"maxRem"`
}

// Config is the full, experiment-scoped fluid ratio configuration.
type Config struct {
	ExperimentID  string  `json:"experimentId"`
	VPMinRem      float64 `json:"vpMinRem"`
	VPMaxRem      float64 `json:"vpMaxRem"`
	MaxContentRem float64 `json:"maxContentRem"`
	Heading       Scale   `json:"heading"`
	Body          Scale   `json:"body"`
	Caption       Scale   `json:"caption"`
	BaseRevision  int64   `json:"baseRevision"`
}

// Violation describes one reason a configuration cannot be saved.
type Violation struct {
	Code    string `json:"code"`
	Path    string `json:"path"`
	Message string `json:"message"`
}

func (v Violation) Error() string {
	if v.Path == "" {
		return fmt.Sprintf("%s: %s", v.Code, v.Message)
	}
	return fmt.Sprintf("%s: %s (%s)", v.Code, v.Message, v.Path)
}

// ValidationError aggregates every rejected dimension of a save attempt.
type ValidationError struct {
	Violations []Violation `json:"violations"`
}

func (e *ValidationError) Error() string {
	if e == nil || len(e.Violations) == 0 {
		return "fluid: invalid configuration"
	}
	return e.Violations[0].Error()
}

// Is lets errors.Is match a ValidationError sentinel.
func (e *ValidationError) Is(target error) bool {
	_, ok := target.(*ValidationError)
	return ok
}
