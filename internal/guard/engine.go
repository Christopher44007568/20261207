package guard

import (
	"errors"
	"fmt"
	"sort"
	"sync"
	"time"
)

// DefaultDataRows is the size of the virtualized table dataset. Degradation
// never removes any of these rows.
const DefaultDataRows = 10000

// Sentinel errors mapped to HTTP status codes.
var (
	ErrScrollNotFound = errors.New("scroll session not found")
	ErrScrollSettled  = errors.New("scroll already settled")
	ErrBadSelection   = errors.New("selection index out of range")
)

// BeginScrollRequest starts a gesture with the current anchor/keyboard.
type BeginScrollRequest struct {
	Anchor   ScrollAnchor `json:"anchor"`
	Keyboard KeyboardPos  `json:"keyboard"`
}

// ScrollBeginResult is returned when a scroll gesture opens.
type ScrollBeginResult struct {
	ScrollID string `json:"scrollId"`
	Version  int64  `json:"version"`
	RunID    string `json:"runId"`
}

// Settlement is the single final result of one scroll plus the guard plan it
// triggers.
type Settlement struct {
	Metric         Metric          `json:"metric"`
	Plan           DegradationPlan `json:"plan"`
	AlreadySettled bool            `json:"alreadySettled"`
}

// StrictResult is the response to a strict-mode toggle.
type StrictResult struct {
	Strict    bool             `json:"strict"`
	Unchanged bool             `json:"unchanged,omitempty"`
	Mode      string           `json:"mode"`
	Plan      DegradationPlan  `json:"plan"`
	Restore   *RestoreSnapshot `json:"restore,omitempty"`
	Run       *RunInfo         `json:"run,omitempty"`
}

// GuardState is the read-only full state snapshot for the status endpoint and
// the demo panel.
type GuardState struct {
	Service         string          `json:"service"`
	Feature         string          `json:"feature"`
	Strict          bool            `json:"strict"`
	Mode            string          `json:"mode"`
	Version         int64           `json:"version"`
	RunID           string          `json:"runId"`
	Budget          Budget          `json:"budget"`
	Plan            DegradationPlan `json:"plan"`
	LastMetric      *Metric         `json:"lastMetric"`
	Anchor          ScrollAnchor    `json:"anchor"`
	Keyboard        KeyboardPos     `json:"keyboard"`
	Selection       []int           `json:"selection"`
	DataRows        int             `json:"dataRows"`
	LateCount       int             `json:"lateCount"`
	AcceptedResults int             `json:"acceptedResults"`
	TaskCount       int             `json:"taskCount"`
}

// Engine is the concurrency-safe guard state machine.
type Engine struct {
	mu       sync.Mutex
	rec      *Recorder
	tasks    TaskStore
	rows     []Row
	selected map[int]bool

	strict  bool
	version int64
	runID   string

	current  *ScrollSession
	last     *Metric
	plan     DegradationPlan
	anchor   ScrollAnchor
	keyboard KeyboardPos

	late     []LateResult
	accepted []RunResult

	scrollSeq int
}

// NewEngine wires the recorder, task store and the fixed large dataset. A nil
// recorder or store gets an in-memory default.
func NewEngine(rec *Recorder, store TaskStore) *Engine {
	if rec == nil {
		rec = NewRecorder()
	}
	if store == nil {
		store = NewMemoryTaskStore()
	}
	engine := &Engine{
		rec:      rec,
		tasks:    store,
		rows:     buildRows(DefaultDataRows),
		selected: map[int]bool{},
		version:  1,
		runID:    "run-1",
		late:     []LateResult{},
		accepted: []RunResult{},
	}
	engine.plan = engine.planForLocked(nil)
	return engine
}

// Recorder exposes the ordered log.
func (e *Engine) Recorder() *Recorder { return e.rec }

// State returns a consistent snapshot of the guard state.
func (e *Engine) State() GuardState {
	e.mu.Lock()
	defer e.mu.Unlock()
	selection := e.sortedSelectionLocked()
	taskCount := len(e.tasks.List())
	var last *Metric
	if e.last != nil {
		metric := *e.last
		last = &metric
	}
	budget := DefaultBudget()
	if e.strict {
		budget = StrictBudget()
	}
	return GuardState{
		Service: "tableguard", Feature: "大表格滚动性能守卫",
		Strict: e.strict, Mode: e.plan.Mode, Version: e.version, RunID: e.runID,
		Budget: budget, Plan: e.plan, LastMetric: last,
		Anchor: e.anchor, Keyboard: e.keyboard, Selection: selection,
		DataRows: len(e.rows), LateCount: len(e.late),
		AcceptedResults: len(e.accepted), TaskCount: taskCount,
	}
}

// RowsInfo describes the dataset.
func (e *Engine) RowsInfo() map[string]any {
	e.mu.Lock()
	defer e.mu.Unlock()
	return map[string]any{
		"totalRows": len(e.rows), "rowHeight": 34, "columns": []string{"index", "id", "name", "department", "score", "status"},
	}
}

// Rows returns a bounded window of the dataset.
func (e *Engine) Rows(from, limit int) []Row {
	e.mu.Lock()
	defer e.mu.Unlock()
	if from < 0 {
		from = 0
	}
	if limit <= 0 {
		limit = 50
	}
	if limit > 500 {
		limit = 500
	}
	if from >= len(e.rows) {
		return []Row{}
	}
	end := from + limit
	if end > len(e.rows) {
		end = len(e.rows)
	}
	return append([]Row(nil), e.rows[from:end]...)
}

// Selection returns the sorted selected row indices.
func (e *Engine) Selection() []int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.sortedSelectionLocked()
}

// SetSelection replaces the selection after validating every index. The
// dataset is never touched.
func (e *Engine) SetSelection(indices []int) ([]int, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	next := map[int]bool{}
	for _, index := range indices {
		if index < 0 || index >= len(e.rows) {
			return nil, fmt.Errorf("%w: index=%d rows=%d", ErrBadSelection, index, len(e.rows))
		}
		next[index] = true
	}
	e.selected = next
	e.refreshPlanContextLocked()
	return e.sortedSelectionLocked(), nil
}

// SetPosition updates the current scroll anchor and keyboard position.
func (e *Engine) SetPosition(anchor ScrollAnchor, keyboard KeyboardPos) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.anchor = anchor
	e.keyboard = keyboard
	e.refreshPlanContextLocked()
}

func (e *Engine) sortedSelectionLocked() []int {
	out := make([]int, 0, len(e.selected))
	for index := range e.selected {
		out = append(out, index)
	}
	sort.Ints(out)
	if out == nil {
		out = []int{}
	}
	return out
}

// refreshPlanContextLocked keeps the plan's preserved-context fields in sync
// with selection/position changes while a degradation is active.
func (e *Engine) refreshPlanContextLocked() {
	selection := e.sortedSelectionLocked()
	e.plan.DataRows = len(e.rows)
	e.plan.DataRetained = true
	e.plan.Selection = selection
	e.plan.SelectionCount = len(selection)
	e.plan.Anchor = e.anchor
	e.plan.Keyboard = e.keyboard
	e.plan.Version = e.version
	e.plan.UpdatedAt = time.Now()
}

// planForLocked builds the decision plan for a metric under the active mode.
// A nil metric is treated as an empty observation. Degradation is only ever
// active in strict mode with at least one budget breach.
func (e *Engine) planForLocked(metric *Metric) DegradationPlan {
	budget := DefaultBudget()
	if e.strict {
		budget = StrictBudget()
	}
	observation := Metric{}
	if metric != nil {
		observation = *metric
	}
	breaches := budget.Evaluate(observation)
	selection := e.sortedSelectionLocked()
	plan := DegradationPlan{
		Strict:           e.strict,
		Breaches:         breaches,
		KeptInteractions: append([]string(nil), KeptInteractions...),
		DataRows:         len(e.rows),
		DataRetained:     true,
		Selection:        selection,
		SelectionCount:   len(selection),
		Anchor:           e.anchor,
		Keyboard:         e.keyboard,
		Version:          e.version,
		UpdatedAt:        time.Now(),
	}
	if e.strict && len(breaches) > 0 {
		plan.Active = true
		plan.Mode = ModeDegraded
		plan.DisabledDraws = degradedFeaturesFor(breaches)
		disabled := map[DrawFeature]bool{}
		for _, feature := range plan.DisabledDraws {
			disabled[feature] = true
		}
		plan.EnabledDraws = nil
		for _, feature := range AllDrawFeatures() {
			if !disabled[feature] {
				plan.EnabledDraws = append(plan.EnabledDraws, feature)
			}
		}
		plan.Reason = fmt.Sprintf("strict budget exceeded: %d budget line(s) over limit", len(breaches))
	} else {
		plan.Active = false
		plan.Mode = ModeFull
		plan.DisabledDraws = []DrawFeature{}
		plan.EnabledDraws = AllDrawFeatures()
		if e.strict {
			plan.Reason = "strict mode armed; latest metric within strict budget"
		} else if len(breaches) > 0 {
			plan.Reason = "strict mode off; over-budget observation is recorded but does not degrade"
		} else {
			plan.Reason = "within budget; full interaction"
		}
	}
	return plan
}

func (e *Engine) emit(event Record) Record {
	if event.Kind == "" {
		event.Kind = "event"
	}
	if event.Time.IsZero() {
		event.Time = time.Now()
	}
	return e.rec.Add(event)
}

func buildRows(count int) []Row {
	families := []string{"林", "陈", "王", "李", "张", "刘", "黄", "周", "吴", "徐"}
	given := []string{"伟", "芳", "娜", "敏", "静", "磊", "军", "洋", "勇", "艳", "杰", "涛", "明", "超", "秀英"}
	departments := []string{"平台工程", "数据中台", "前端体验", "基础架构", "质量保障", "安全合规"}
	statuses := []string{"在线", "忙碌", "离线", "会议中"}
	rows := make([]Row, count)
	for i := 0; i < count; i++ {
		rows[i] = Row{
			Index:      i,
			ID:         fmt.Sprintf("TB-%06d", i+1),
			Name:       families[i%len(families)] + given[(i*7+3)%len(given)],
			Department: departments[i%len(departments)],
			Score:      60 + (i*13)%40,
			Status:     statuses[i%len(statuses)],
		}
	}
	return rows
}

// BeginScroll opens a new gesture for the current measurement version.
func (e *Engine) BeginScroll(req BeginScrollRequest) ScrollBeginResult {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.scrollSeq++
	id := fmt.Sprintf("scroll-%d", e.scrollSeq)
	session := NewScrollSession(id, e.version, e.runID, req.Anchor, req.Keyboard)
	e.current = session
	e.anchor = req.Anchor
	e.keyboard = req.Keyboard
	e.emit(Record{
		Action: "scroll.begin", OK: true,
		Data: map[string]any{
			"scrollId": id, "version": e.version, "runId": e.runID,
			"anchor": req.Anchor, "keyboard": req.Keyboard,
		},
	})
	return ScrollBeginResult{ScrollID: id, Version: e.version, RunID: e.runID}
}

// AddSample appends a frame sample to the open gesture.
func (e *Engine) AddSample(scrollID string, sample Sample) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.current == nil || e.current.ID != scrollID {
		return fmt.Errorf("%w: %s", ErrScrollNotFound, scrollID)
	}
	if e.current.Settled() != nil {
		return fmt.Errorf("%w: %s", ErrScrollSettled, scrollID)
	}
	e.current.AddSample(sample)
	return nil
}

// FinishScroll settles the gesture exactly once and applies the strict-mode
// decision. A repeated finish returns the cached settlement without a new
// settlement record.
func (e *Engine) FinishScroll(scrollID string) (Settlement, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.current == nil || e.current.ID != scrollID {
		return Settlement{}, fmt.Errorf("%w: %s", ErrScrollNotFound, scrollID)
	}
	if settled := e.current.Settled(); settled != nil {
		return Settlement{Metric: *settled, Plan: e.plan, AlreadySettled: true}, nil
	}
	metric := e.current.Finish()
	e.last = metric
	e.emit(Record{
		Action: "scroll.settled", OK: true, Message: "one scroll settled once",
		Data: map[string]any{"metric": *metric, "sampleCount": metric.Samples},
	})
	plan := e.planForLocked(metric)
	e.applyPlanTransitionLocked(plan)
	e.plan = plan
	return Settlement{Metric: *metric, Plan: plan, AlreadySettled: false}, nil
}

// applyPlanTransitionLocked records mode transitions so the ordered log shows
// when degradation starts and when full interaction is restored.
func (e *Engine) applyPlanTransitionLocked(plan DegradationPlan) {
	if plan.Active && !e.plan.Active {
		e.emit(Record{Action: "guard.degraded", OK: true, Message: plan.Reason, Data: map[string]any{"plan": plan}})
	} else if !plan.Active && e.plan.Active {
		e.emit(Record{Action: "guard.full-restored", OK: true, Message: "budget back within limits", Data: map[string]any{"plan": plan}})
	}
}

// SetStrict arms or disarms strict mode. Enabling re-evaluates the latest
// settled metric so an over-budget observation already on record degrades
// immediately. Disabling restores full interaction, returns the current
// anchor/keyboard restore snapshot and starts a fresh measurement run.
func (e *Engine) SetStrict(enabled bool) StrictResult {
	e.mu.Lock()
	defer e.mu.Unlock()
	if enabled == e.strict {
		return StrictResult{Strict: e.strict, Unchanged: true, Mode: e.plan.Mode, Plan: e.plan}
	}
	e.strict = enabled
	if enabled {
		plan := e.planForLocked(e.last)
		e.applyPlanTransitionLocked(plan)
		e.plan = plan
		e.emit(Record{Action: "strict.enabled", OK: true, Data: map[string]any{"budget": StrictBudget()}})
		return StrictResult{Strict: true, Mode: plan.Mode, Plan: plan}
	}
	plan := e.planForLocked(nil)
	e.plan = plan
	info := e.bumpVersionLocked("strict-exit-remeasure")
	snapshot := RestoreSnapshot{
		Reason:    "strict mode exited; restore anchor and keyboard then re-measure",
		Anchor:    e.anchor,
		Keyboard:  e.keyboard,
		Selection: e.sortedSelectionLocked(),
		Version:   info.Version,
		RunID:     info.RunID,
		Strict:    false,
		Mode:      ModeFull,
	}
	e.emit(Record{Action: "strict.exited", OK: true, Data: map[string]any{"restore": snapshot}})
	e.emit(Record{Action: "position.restore", OK: true, Data: map[string]any{
		"anchor": e.anchor, "keyboard": e.keyboard, "selection": snapshot.Selection,
	}})
	e.emit(Record{Action: "guard.full-restored", OK: true, Data: map[string]any{"plan": plan}})
	return StrictResult{Strict: false, Mode: ModeFull, Plan: plan, Restore: &snapshot, Run: &info}
}

// Rerun starts a fresh measurement version. Every later result must match
// the new version or be isolated.
func (e *Engine) Rerun(reason string) RunInfo {
	e.mu.Lock()
	defer e.mu.Unlock()
	if reason == "" {
		reason = "manual-rerun"
	}
	return e.bumpVersionLocked(reason)
}

func (e *Engine) bumpVersionLocked(reason string) RunInfo {
	e.version++
	e.runID = fmt.Sprintf("run-%d", e.version)
	info := RunInfo{Version: e.version, RunID: e.runID, Reason: reason}
	e.emit(Record{Action: "guard.rerun", OK: true, Message: reason, Data: map[string]any{"run": info}})
	return info
}

// SubmitResult version-checks an asynchronous result. A stale version is
// quarantined in LateResults and never applied to the current run.
func (e *Engine) SubmitResult(result RunResult) ResultAck {
	e.mu.Lock()
	defer e.mu.Unlock()
	if result.Version != e.version {
		late := LateResult{
			ArrivedAt:      time.Now(),
			ResultVersion:  result.Version,
			CurrentVersion: e.version,
			RunID:          result.RunID,
			Reason:         "version_mismatch",
			Payload:        resultPayload(result),
		}
		e.late = append(e.late, late)
		e.emit(Record{Action: "result.late-isolated", OK: true, Message: "stale version result isolated", Data: map[string]any{
			"resultVersion": result.Version, "currentVersion": e.version,
			"reason": "version_mismatch", "lateCount": len(e.late),
		}})
		return ResultAck{
			Accepted: false, Isolated: true, Reason: "version_mismatch",
			CurrentVersion: e.version, CurrentRunID: e.runID,
		}
	}
	e.accepted = append(e.accepted, result)
	e.emit(Record{Action: "result.accepted", OK: true, Data: map[string]any{
		"version": result.Version, "runId": e.runID, "source": result.Source,
	}})
	return ResultAck{Accepted: true, CurrentVersion: e.version, CurrentRunID: e.runID}
}

// LateResults returns the isolated stale results.
func (e *Engine) LateResults() []LateResult {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := append([]LateResult(nil), e.late...)
	if out == nil {
		out = []LateResult{}
	}
	return out
}

func resultPayload(result RunResult) map[string]any {
	payload := map[string]any{
		"renderCalls": result.RenderCalls, "visibleNodes": result.VisibleNodes,
		"inputLatencyMs": result.InputLatencyMS, "source": result.Source,
	}
	for key, value := range result.Payload {
		payload[key] = value
	}
	return payload
}

// CreateTask starts a cancellable flow task under the current run version.
func (e *Engine) CreateTask(kind string, total int) *FlowTask {
	e.mu.Lock()
	defer e.mu.Unlock()
	if kind == "" {
		kind = "measure"
	}
	if total < 0 {
		total = 0
	}
	task := e.tasks.Create(kind, total, e.version)
	e.emit(Record{Action: "task.created", OK: true, Data: map[string]any{
		"taskId": task.ID, "kind": kind, "total": total, "runVersion": e.version,
	}})
	return task
}

// AdvanceTask stages the next chunk of generated records.
func (e *Engine) AdvanceTask(id string, count int) (*FlowTask, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	task, err := e.tasks.Advance(id, count)
	if err != nil {
		return nil, err
	}
	action := "task.advanced"
	if task.Status == TaskCompleted {
		action = "task.completed"
	}
	e.emit(Record{Action: action, OK: true, Data: map[string]any{
		"taskId": id, "status": task.Status, "cursor": task.Cursor, "staged": len(task.Staged),
	}})
	return task, nil
}

// StageTask appends caller-provided staged records, with task identity stamped
// by the store.
func (e *Engine) StageTask(id, kind string, payloads []map[string]any) (*FlowTask, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	task, err := e.tasks.Stage(id, kind, payloads)
	if err != nil {
		return nil, err
	}
	e.emit(Record{Action: "task.staged", OK: true, Data: map[string]any{
		"taskId": id, "cursor": task.Cursor, "staged": len(task.Staged),
	}})
	return task, nil
}

// CancelTask cancels a running task while keeping every staged record.
func (e *Engine) CancelTask(id string) (*FlowTask, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	task, err := e.tasks.Cancel(id)
	if err != nil {
		return nil, err
	}
	e.emit(Record{Action: "task.canceled", OK: true, Data: map[string]any{
		"taskId": id, "status": task.Status, "staged": len(task.Staged),
		"recordsCarryTaskIdentity": allRecordsHaveTaskID(task),
	}})
	return task, nil
}

// ResumeTask resumes a canceled task under the same identity.
func (e *Engine) ResumeTask(id string) (*FlowTask, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	task, err := e.tasks.Resume(id)
	if err != nil {
		return nil, err
	}
	e.emit(Record{Action: "task.resumed", OK: true, Data: map[string]any{
		"taskId": id, "status": task.Status, "cursor": task.Cursor, "staged": len(task.Staged),
	}})
	return task, nil
}

// GetTask returns one task.
func (e *Engine) GetTask(id string) (*FlowTask, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.tasks.Get(id)
}

// ListTasks returns all tasks.
func (e *Engine) ListTasks() []*FlowTask {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.tasks.List()
}

func allRecordsHaveTaskID(task *FlowTask) bool {
	for _, record := range task.Staged {
		if record.TaskID != task.ID {
			return false
		}
	}
	return true
}
