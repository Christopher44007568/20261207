package guard

import (
	"testing"
)

func newTestEngine(t *testing.T) *Engine {
	t.Helper()
	return NewEngine(NewRecorder(), NewMemoryTaskStore())
}

func overBudgetSamples() []Sample {
	return []Sample{
		{RenderCalls: 40, VisibleNodes: 40, InputLatencyMS: 8},
		{RenderCalls: 90, VisibleNodes: 80, InputLatencyMS: 20},
		{RenderCalls: 260, VisibleNodes: 120, InputLatencyMS: 48},
	}
}

func TestScrollSettlesExactlyOnceWithFinalMetrics(t *testing.T) {
	engine := newTestEngine(t)
	begin := engine.BeginScroll(BeginScrollRequest{
		Anchor:   ScrollAnchor{FirstVisibleIndex: 10, ScrollTop: 340, RowHeight: 34},
		Keyboard: KeyboardPos{FocusedRow: 12},
	})
	for _, sample := range []Sample{
		{RenderCalls: 12, VisibleNodes: 16, InputLatencyMS: 5},
		{RenderCalls: 25, VisibleNodes: 19, InputLatencyMS: 7},
		{RenderCalls: 41, VisibleNodes: 21, InputLatencyMS: 9},
	} {
		if err := engine.AddSample(begin.ScrollID, sample); err != nil {
			t.Fatalf("AddSample: %v", err)
		}
	}

	settlement, err := engine.FinishScroll(begin.ScrollID)
	if err != nil {
		t.Fatalf("FinishScroll: %v", err)
	}
	if settlement.AlreadySettled {
		t.Fatal("first finish must not be AlreadySettled")
	}
	metric := settlement.Metric
	if metric.RenderCalls != 41 {
		t.Errorf("RenderCalls = %d, want final cumulative 41", metric.RenderCalls)
	}
	if metric.VisibleNodes != 21 {
		t.Errorf("VisibleNodes = %d, want peak 21", metric.VisibleNodes)
	}
	if metric.InputLatencyMS != 9 {
		t.Errorf("InputLatencyMS = %v, want peak 9", metric.InputLatencyMS)
	}
	if metric.Samples != 3 {
		t.Errorf("Samples = %d, want 3", metric.Samples)
	}

	again, err := engine.FinishScroll(begin.ScrollID)
	if err != nil {
		t.Fatalf("second FinishScroll: %v", err)
	}
	if !again.AlreadySettled {
		t.Fatal("repeated finish must be idempotent")
	}

	settledRecords := engine.Recorder().After(0, "event", "scroll.settled", 0)
	if len(settledRecords) != 1 {
		t.Fatalf("scroll.settled records = %d, want exactly 1", len(settledRecords))
	}

	if err := engine.AddSample(begin.ScrollID, Sample{RenderCalls: 999}); err == nil {
		t.Fatal("adding a sample after settlement must fail")
	}
}

func TestStrictOverBudgetDegradesOnlyDrawsAndKeepsDataAndSelection(t *testing.T) {
	engine := newTestEngine(t)
	if _, err := engine.SetSelection([]int{7, 42}); err != nil {
		t.Fatalf("SetSelection: %v", err)
	}

	begin := engine.BeginScroll(BeginScrollRequest{
		Anchor:   ScrollAnchor{FirstVisibleIndex: 120, ScrollTop: 4080, ViewportHeight: 560, RowHeight: 34},
		Keyboard: KeyboardPos{FocusedRow: 123, ActiveCell: "name"},
	})
	for _, sample := range overBudgetSamples() {
		if err := engine.AddSample(begin.ScrollID, sample); err != nil {
			t.Fatalf("AddSample: %v", err)
		}
	}

	// Strict is off during the scroll: the over-budget observation is recorded
	// but must not degrade anything.
	settlement, err := engine.FinishScroll(begin.ScrollID)
	if err != nil {
		t.Fatalf("FinishScroll: %v", err)
	}
	if settlement.Plan.Active || settlement.Plan.Mode != ModeFull {
		t.Fatalf("degradation while strict off: active=%v mode=%s", settlement.Plan.Active, settlement.Plan.Mode)
	}

	// Enabling strict re-evaluates the settled metric and degrades.
	strict := engine.SetStrict(true)
	if !strict.Strict || strict.Mode != ModeDegraded || !strict.Plan.Active {
		t.Fatalf("strict enable should degrade: %+v", strict)
	}
	plan := strict.Plan
	if len(plan.DisabledDraws) == 0 {
		t.Fatal("degradation must disable at least one non-critical draw feature")
	}
	for _, feature := range plan.DisabledDraws {
		if !isNonCriticalFeature(feature) {
			t.Errorf("degradation disabled critical feature %q", feature)
		}
	}
	if plan.DataRows != DefaultDataRows || !plan.DataRetained {
		t.Errorf("data must be retained: rows=%d retained=%v", plan.DataRows, plan.DataRetained)
	}
	if plan.SelectionCount != 2 || len(plan.Selection) != 2 || plan.Selection[0] != 7 || plan.Selection[1] != 42 {
		t.Errorf("selection must survive degradation: %+v", plan.Selection)
	}

	// The underlying dataset and selection are untouched.
	if rows := engine.Rows(7, 1); len(rows) != 1 || rows[0].Index != 7 || rows[0].ID == "" {
		t.Fatalf("row 7 missing after degradation: %+v", rows)
	}
	if rows := engine.Rows(42, 1); len(rows) != 1 || rows[0].Index != 42 {
		t.Fatalf("row 42 missing after degradation: %+v", rows)
	}
	if selection := engine.Selection(); len(selection) != 2 || selection[0] != 7 || selection[1] != 42 {
		t.Fatalf("engine selection changed: %v", selection)
	}

	degradedEvents := engine.Recorder().After(0, "event", "guard.degraded", 0)
	if len(degradedEvents) != 1 {
		t.Fatalf("guard.degraded events = %d, want 1", len(degradedEvents))
	}
}

func TestStrictArmedBeforeScrollDegradesAndHealthyScrollRestoresFull(t *testing.T) {
	engine := newTestEngine(t)
	engine.SetStrict(true)

	bad := engine.BeginScroll(BeginScrollRequest{})
	for _, sample := range overBudgetSamples() {
		_ = engine.AddSample(bad.ScrollID, sample)
	}
	badSettlement, err := engine.FinishScroll(bad.ScrollID)
	if err != nil {
		t.Fatal(err)
	}
	if !badSettlement.Plan.Active {
		t.Fatal("strict armed + over budget must degrade on settlement")
	}

	good := engine.BeginScroll(BeginScrollRequest{})
	for _, sample := range []Sample{{RenderCalls: 20, VisibleNodes: 18, InputLatencyMS: 6}} {
		_ = engine.AddSample(good.ScrollID, sample)
	}
	goodSettlement, err := engine.FinishScroll(good.ScrollID)
	if err != nil {
		t.Fatal(err)
	}
	if goodSettlement.Plan.Active || goodSettlement.Plan.Mode != ModeFull {
		t.Fatalf("healthy follow-up scroll should restore full plan: %+v", goodSettlement.Plan)
	}
}

func TestExitStrictRestoresPositionAndStartsNewVersion(t *testing.T) {
	engine := newTestEngine(t)
	if _, err := engine.SetSelection([]int{7, 42}); err != nil {
		t.Fatal(err)
	}
	engine.SetStrict(true)
	begin := engine.BeginScroll(BeginScrollRequest{
		Anchor:   ScrollAnchor{FirstVisibleIndex: 120, ScrollTop: 4080, ViewportHeight: 560, RowHeight: 34},
		Keyboard: KeyboardPos{FocusedRow: 123, ActiveCell: "name"},
	})
	for _, sample := range overBudgetSamples() {
		_ = engine.AddSample(begin.ScrollID, sample)
	}
	if _, err := engine.FinishScroll(begin.ScrollID); err != nil {
		t.Fatal(err)
	}
	if state := engine.State(); state.Mode != ModeDegraded {
		t.Fatalf("precondition: mode=%s", state.Mode)
	}

	exit := engine.SetStrict(false)
	if exit.Strict || exit.Mode != ModeFull || exit.Restore == nil || exit.Run == nil {
		t.Fatalf("exit result invalid: %+v", exit)
	}
	restore := exit.Restore
	if restore.Anchor.FirstVisibleIndex != 120 || restore.Anchor.ScrollTop != 4080 {
		t.Errorf("anchor not restored: %+v", restore.Anchor)
	}
	if restore.Keyboard.FocusedRow != 123 || restore.Keyboard.ActiveCell != "name" {
		t.Errorf("keyboard position not restored: %+v", restore.Keyboard)
	}
	if len(restore.Selection) != 2 || restore.Selection[0] != 7 || restore.Selection[1] != 42 {
		t.Errorf("selection not preserved in restore snapshot: %v", restore.Selection)
	}
	if restore.Version != 2 || restore.RunID != "run-2" {
		t.Errorf("re-measure run = v%d/%s, want v2/run-2", restore.Version, restore.RunID)
	}
	if state := engine.State(); state.Strict || state.Mode != ModeFull || state.Version != 2 {
		t.Fatalf("state after exit wrong: %+v", state)
	}
	if len(exit.Plan.EnabledDraws) != len(AllDrawFeatures()) || exit.Plan.Active {
		t.Fatal("full draw set must be re-enabled on exit")
	}

	// A result carrying the pre-exit version is a late result and is isolated.
	ack := engine.SubmitResult(RunResult{Version: 1, RenderCalls: 999})
	if ack.Accepted || !ack.Isolated || ack.Reason != "version_mismatch" || ack.CurrentVersion != 2 {
		t.Fatalf("old-version result should be isolated: %+v", ack)
	}
	late := engine.LateResults()
	if len(late) != 1 || late[0].Reason != "version_mismatch" || late[0].ResultVersion != 1 {
		t.Fatalf("late bucket wrong: %+v", late)
	}
	if ackCurrent := engine.SubmitResult(RunResult{Version: 2}); !ackCurrent.Accepted {
		t.Fatal("current-version result must be accepted")
	}

	actions := map[string]bool{}
	for _, record := range engine.Recorder().Snapshot() {
		actions[record.Action] = true
	}
	for _, want := range []string{"strict.exited", "position.restore", "guard.rerun", "guard.full-restored", "result.late-isolated"} {
		if !actions[want] {
			t.Errorf("ordered log missing action %q", want)
		}
	}
}

func TestRerunEveryTimeChecksVersionAndIsolates(t *testing.T) {
	engine := newTestEngine(t)
	info2 := engine.Rerun("manual-rerun")
	if info2.Version != 2 || info2.RunID != "run-2" {
		t.Fatalf("first rerun = %+v", info2)
	}
	if ack := engine.SubmitResult(RunResult{Version: 1}); !ack.Isolated {
		t.Fatal("v1 result after rerun to v2 must be isolated")
	}
	info3 := engine.Rerun("manual-rerun")
	if info3.Version != 3 {
		t.Fatalf("second rerun version = %d, want 3", info3.Version)
	}
	if ack := engine.SubmitResult(RunResult{Version: 2}); !ack.Isolated {
		t.Fatal("v2 result after rerun to v3 must be isolated")
	}
	if ack := engine.SubmitResult(RunResult{Version: 3, Source: "sampler"}); !ack.Accepted {
		t.Fatal("v3 result must be accepted")
	}
	late := engine.LateResults()
	if len(late) != 2 {
		t.Fatalf("late results = %d, want 2", len(late))
	}
	state := engine.State()
	if state.AcceptedResults != 1 || state.LateCount != 2 {
		t.Fatalf("counts wrong: accepted=%d late=%d", state.AcceptedResults, state.LateCount)
	}
}

func TestSelectionValidationKeepsPreviousSelection(t *testing.T) {
	engine := newTestEngine(t)
	if _, err := engine.SetSelection([]int{1, 2, 2, 0}); err != nil {
		t.Fatal(err)
	}
	if got := engine.Selection(); len(got) != 3 || got[0] != 0 || got[1] != 1 || got[2] != 2 {
		t.Fatalf("selection should be sorted deduped: %v", got)
	}
	if _, err := engine.SetSelection([]int{999999}); err == nil {
		t.Fatal("out-of-range selection must error")
	}
	if got := engine.Selection(); len(got) != 3 {
		t.Fatalf("failed selection must not mutate prior selection: %v", got)
	}
}

func TestSamplesFromSupersededScrollAreRejected(t *testing.T) {
	engine := newTestEngine(t)
	first := engine.BeginScroll(BeginScrollRequest{})
	if err := engine.AddSample(first.ScrollID, Sample{RenderCalls: 10}); err != nil {
		t.Fatal(err)
	}
	if _, err := engine.FinishScroll(first.ScrollID); err != nil {
		t.Fatal(err)
	}

	second := engine.BeginScroll(BeginScrollRequest{})
	if second.ScrollID == first.ScrollID {
		t.Fatal("scroll ids must be unique")
	}

	// A late sample for the previous (already settled) gesture cannot touch
	// the new gesture's settlement.
	if err := engine.AddSample(first.ScrollID, Sample{RenderCalls: 999}); err == nil {
		t.Fatal("sample for settled old scroll must be rejected")
	}
	for _, sample := range []Sample{{RenderCalls: 5, VisibleNodes: 12, InputLatencyMS: 4}} {
		if err := engine.AddSample(second.ScrollID, sample); err != nil {
			t.Fatal(err)
		}
	}
	settlement, err := engine.FinishScroll(second.ScrollID)
	if err != nil {
		t.Fatal(err)
	}
	if settlement.Metric.RenderCalls != 5 {
		t.Fatalf("new scroll must not see old samples: renderCalls=%d", settlement.Metric.RenderCalls)
	}
	if settled := engine.Recorder().After(0, "event", "scroll.settled", 0); len(settled) != 2 {
		t.Fatalf("two gestures should each settle once, got %d records", len(settled))
	}
}

func TestBudgetEvaluation(t *testing.T) {
	budget := StrictBudget()
	breaches := budget.Evaluate(Metric{RenderCalls: 61, VisibleNodes: 33, InputLatencyMS: 17, PeakLatencyMS: 17})
	if len(breaches) != 3 {
		t.Fatalf("expected 3 breaches, got %+v", breaches)
	}
	if ok := budget.Evaluate(Metric{RenderCalls: 60, VisibleNodes: 32, InputLatencyMS: 16}); len(ok) != 0 {
		t.Fatalf("boundary values must pass: %+v", ok)
	}
}

func isNonCriticalFeature(feature DrawFeature) bool {
	switch feature {
	case DrawRowStripes, DrawRowShadows, DrawRichCells, DrawHoverFX, DrawOverscan, DrawDecorGradient:
		return true
	default:
		return false
	}
}
