// Package samples provides static animation phase and checkpoint samples.
//
// The samples exist only to reproduce interruption paths on clients. They are
// read-only: the service never stores user animation drafts or any other
// mutable per-user state.
package samples

// Phase is one stage of a coordinated multi-element animation.
type Phase string

const (
	PhaseEnter Phase = "enter"
	PhaseWait  Phase = "wait"
	PhaseExit  Phase = "exit"
)

// ElementState describes one element at a checkpoint. The client maps these
// generic style hints onto its own DOM/CSS implementation.
type ElementState struct {
	ElementID   string            `json:"elementId"`
	VisualState string            `json:"visualState"`
	Business    string            `json:"businessState"`
	Style       map[string]string `json:"style"`
	TimerHeld   bool              `json:"timerHeld"`
}

// Checkpoint is a consistent rest point: every element's visual state equals
// its business state here, so an interruption can roll back without drifting.
type Checkpoint struct {
	ID         string         `json:"id"`
	AfterPhase Phase          `json:"afterPhase"`
	Sequence   int            `json:"sequence"`
	Elements   []ElementState `json:"elements"`
}

// PhaseSpec declares how long one phase is expected to last and whether it
// owns a timer that must be released on cancellation.
type PhaseSpec struct {
	Phase   Phase  `json:"phase"`
	DelayMS int    `json:"delayMs"`
	Note    string `json:"note,omitempty"`
}

// Sample is a complete reproducible interruption path.
type Sample struct {
	ID          string       `json:"id"`
	Title       string       `json:"title"`
	Description string       `json:"description"`
	Phases      []PhaseSpec  `json:"phases"`
	Checkpoints []Checkpoint `json:"checkpoints"`

	// InterruptAfter is the phase during which the simulated user action fires.
	InterruptAfter Phase `json:"interruptAfter"`

	// RollbackCheckpoint is the checkpoint the client must return to after the
	// interruption; business and visual states converge there.
	RollbackCheckpoint string `json:"rollbackCheckpoint"`

	// ReducedMotion reports whether the path exercises the reduced-motion
	// behaviour (jump directly to the final operable state).
	ReducedMotion bool `json:"reducedMotion,omitempty"`

	// CancelPath marks a path that ends in cancellation and asserts that every
	// timer and inline style is released.
	CancelPath bool `json:"cancelPath,omitempty"`
}
