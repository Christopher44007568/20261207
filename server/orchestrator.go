package server

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"sync"
	"time"
)

// RunStatus describes the lifecycle of one orchestration run.
type RunStatus string

const (
	RunRunning   RunStatus = "running"
	RunSucceeded RunStatus = "succeeded"
	RunFailed    RunStatus = "failed"
	RunConflict  RunStatus = "conflict" // aborted: layout changed concurrently
)

// Attempt is one verifiable evidence record for a single step try.
type Attempt struct {
	RunID    string    `json:"runId"`
	Step     string    `json:"step"`
	SlotID   string    `json:"slotId"`
	SlotName string    `json:"slotName"`
	Try      int       `json:"try"`
	OK       bool      `json:"ok"`
	Err      string    `json:"err,omitempty"`
	At       time.Time `json:"at"`
}

// Run is one execution of nested-slot layout orchestration.
type Run struct {
	ID           string    `json:"id"`
	Generation   int       `json:"generation"` // rotates every run; old tasks never reuse it
	BaseVersion  int64     `json:"baseVersion"`
	Status       RunStatus `json:"status"`
	StartedAt    time.Time `json:"startedAt"`
	FinishedAt   time.Time `json:"finishedAt,omitempty"`
	Attempts     []Attempt `json:"attempts"`
	StepsTotal   int       `json:"stepsTotal"`
	StepsDone    int       `json:"stepsDone"`
	RetriesTotal int       `json:"retriesTotal"`
	Detail       string    `json:"detail,omitempty"`
}

// StepFunc performs one slot step. It returns an error for a transient
// failure, which the orchestrator retries with backoff.
type StepFunc func(slot *Slot, try int) error

var ErrRunActive = errors.New("an orchestration run is already active")

// Orchestrator runs nested-slot layout orchestration with failure retry and
// keeps an audit trail of every attempt as verifiable evidence.
type Orchestrator struct {
	store      *Store
	step       StepFunc
	maxTries   int
	backoff    time.Duration
	mu         sync.Mutex
	active     bool
	generation int
	runs       []*Run
	maxRunHist int
}

func NewOrchestrator(store *Store, step StepFunc) *Orchestrator {
	return &Orchestrator{
		store:      store,
		step:       step,
		maxTries:   3,
		backoff:    50 * time.Millisecond,
		maxRunHist: 100,
	}
}

// SetRetryPolicy tunes retry behaviour (mainly for tests).
func (o *Orchestrator) SetRetryPolicy(maxTries int, backoff time.Duration) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if maxTries > 0 {
		o.maxTries = maxTries
	}
	o.backoff = backoff
}

// Start begins a new orchestration run. A finished run is never reused: every
// Start mints a fresh run ID and bumps the generation, so a nested-slot
// section re-run after the old task ends always operates under a new identity.
func (o *Orchestrator) Start() (*Run, error) {
	o.mu.Lock()
	if o.active {
		o.mu.Unlock()
		return nil, ErrRunActive
	}
	o.active = true
	o.generation++
	run := &Run{
		ID:          fmt.Sprintf("run-%d-%s", o.generation, randSuffix()),
		Generation:  o.generation,
		Status:      RunRunning,
		StartedAt:   time.Now().UTC(),
		BaseVersion: o.store.Version(),
	}
	o.runs = append(o.runs, run)
	if len(o.runs) > o.maxRunHist {
		o.runs = o.runs[len(o.runs)-o.maxRunHist:]
	}
	o.mu.Unlock()

	go o.execute(run)
	return snapshotRun(run), nil
}

func (o *Orchestrator) execute(run *Run) {
	layout := o.store.Get()
	slots := Flatten(layout.Slots)
	o.update(run, func(r *Run) { r.StepsTotal = len(slots) })

	for _, slot := range slots {
		// Recovery rule for concurrent modification: if the layout version
		// moved since this run started, abort instead of writing over the
		// newer state. The attempts so far remain as evidence.
		if v := o.store.Version(); v != run.BaseVersion {
			o.finish(run, RunConflict, fmt.Sprintf(
				"layout changed concurrently (version %d -> %d); run aborted, retry with a new run",
				run.BaseVersion, v))
			return
		}
		o.applyStep(run, slot)
		if o.statusOf(run) == RunFailed {
			return
		}
	}
	o.finish(run, RunSucceeded, "all nested slot steps applied")
}

func (o *Orchestrator) applyStep(run *Run, slot *Slot) {
	maxTries, backoff := o.retryPolicy()
	for try := 1; try <= maxTries; try++ {
		err := o.step(slot, try)
		o.record(run, Attempt{
			RunID: run.ID, Step: "apply-slot", SlotID: slot.ID, SlotName: slot.Name,
			Try: try, OK: err == nil, Err: errString(err), At: time.Now().UTC(),
		})
		if err == nil {
			o.update(run, func(r *Run) { r.StepsDone++ })
			return
		}
		o.update(run, func(r *Run) { r.RetriesTotal++ })
		if try < maxTries && backoff > 0 {
			time.Sleep(backoff * time.Duration(try))
		}
	}
	o.finish(run, RunFailed, fmt.Sprintf("slot %q failed after %d attempts", slot.Name, maxTries))
}

// Runs returns snapshots of all recorded runs (evidence log).
func (o *Orchestrator) Runs() []*Run {
	o.mu.Lock()
	defer o.mu.Unlock()
	out := make([]*Run, 0, len(o.runs))
	for _, r := range o.runs {
		out = append(out, snapshotRun(r))
	}
	return out
}

// RunByID returns one run snapshot, or nil.
func (o *Orchestrator) RunByID(id string) *Run {
	o.mu.Lock()
	defer o.mu.Unlock()
	for _, r := range o.runs {
		if r.ID == id {
			return snapshotRun(r)
		}
	}
	return nil
}

func (o *Orchestrator) retryPolicy() (int, time.Duration) {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.maxTries, o.backoff
}

func (o *Orchestrator) statusOf(run *Run) RunStatus {
	o.mu.Lock()
	defer o.mu.Unlock()
	return run.Status
}

func (o *Orchestrator) record(run *Run, a Attempt) {
	o.mu.Lock()
	defer o.mu.Unlock()
	run.Attempts = append(run.Attempts, a)
}

func (o *Orchestrator) update(run *Run, fn func(*Run)) {
	o.mu.Lock()
	defer o.mu.Unlock()
	fn(run)
}

func (o *Orchestrator) finish(run *Run, status RunStatus, detail string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	run.Status = status
	run.Detail = detail
	run.FinishedAt = time.Now().UTC()
	o.active = false
}

func snapshotRun(r *Run) *Run {
	cp := *r
	cp.Attempts = append([]Attempt(nil), r.Attempts...)
	return &cp
}

func randSuffix() string {
	var b [4]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b[:])
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}
