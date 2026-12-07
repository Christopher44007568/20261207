package focusround

import (
	"strings"
	"testing"

	"focusoutline/internal/theme"
)

func testCatalog() Catalog {
	return Catalog{
		CatalogVersion: "test-catalog",
		Sections:       []Section{{ID: "buttons", Label: "按钮"}, {ID: "links", Label: "链接"}, {ID: "composites", Label: "复合"}},
		Targets: []Target{
			{ID: "btn-a", Section: "buttons", Kind: "button", Label: "按钮A", Selector: `[data-focus-target="btn-a"]`, Coordinate: "buttons/btn-a/outline", Focusable: true},
			{ID: "link-a", Section: "links", Kind: "link", Label: "链接A", Selector: `[data-focus-target="link-a"]`, Coordinate: "links/link-a/outline", Focusable: true},
			{ID: "cmp-a", Section: "composites", Kind: "tabs", Label: "标签A", Selector: `[data-focus-target="cmp-a"]`, Coordinate: "composites/cmp-a/outline", Focusable: true, Composite: true},
			{ID: "btn-off", Section: "buttons", Kind: "button", Label: "禁用", Selector: `[data-focus-target="btn-off"]`, Coordinate: "buttons/btn-off/outline", Focusable: false},
		},
	}
}

func testManager() *Manager {
	return NewManager(testCatalog(), Config{DelayMS: 0, Fault: FaultConfig{Mode: "off"}})
}

func matchingObservation() *Observation {
	return &Observation{Focused: true, OutlineColor: "#0969da", OutlineWidth: 3, OutlineStyle: "solid", OutlineOffset: 2, RatioSurface: 5.9, OcclusionPct: 0}
}

func TestFilterAndPlanOrdering(t *testing.T) {
	m := testManager()
	links := FilterTargets(m.CatalogSnapshot(), Filters{Kinds: []string{"link"}, FocusableOnly: true})
	if len(links) != 1 || links[0].ID != "link-a" {
		t.Fatalf("kind filter failed: %+v", links)
	}
	focusable := FilterTargets(m.CatalogSnapshot(), Filters{FocusableOnly: true})
	if len(focusable) != 3 {
		t.Fatalf("focusableOnly should drop disabled target, got %d", len(focusable))
	}
	plan := PlanTargets(m.CatalogSnapshot(), Selection{ObjectID: "link-a"}, Filters{Kinds: []string{"link", "button"}, FocusableOnly: true})
	if plan[0].ID != "link-a" {
		t.Fatalf("selected object should be first, got %s", plan[0].ID)
	}
	q := FilterTargets(m.CatalogSnapshot(), Filters{Query: "标签", FocusableOnly: true})
	if len(q) != 1 || q[0].ID != "cmp-a" {
		t.Fatalf("query filter failed: %+v", q)
	}
}

func TestFailOnceRecoveryAndLedgerCoordinates(t *testing.T) {
	m := testManager()
	r := m.CreateRound(CreateRequest{
		Selection:     Selection{ObjectID: "btn-a"},
		Filters:       Filters{Kinds: []string{"button", "link", "composite"}, FocusableOnly: true},
		SourceVersion: "v7",
		Mode:          theme.ModeLight,
		Outline:       theme.Outline{Color: "#0969da", Width: 3, Style: "solid", Offset: 2},
		DelayMS:       0,
		Fault:         &FaultConfig{Mode: "fail-once", AtSeq: 2, Code: "FOCUS_RING_OCCLUDED", Reason: "焦点环被悬浮遮挡条覆盖"},
	})
	if len(r.Planned) != 3 || r.Planned[0].ID != "btn-a" {
		t.Fatalf("unexpected plan: %+v", r.Planned)
	}

	if _, _, apiErr := m.SubmitOp(r.ID, OpRequest{Seq: 1, SourceVersion: "v7", Observation: matchingObservation()}); apiErr != nil {
		t.Fatalf("seq1 should succeed: %v", apiErr)
	}
	failed, op, apiErr := m.SubmitOp(r.ID, OpRequest{Seq: 2, SourceVersion: "v7", Observation: matchingObservation()})
	if apiErr == nil || apiErr.Code != "FOCUS_RING_OCCLUDED" {
		t.Fatalf("seq2 should raise injected fault, got %+v", apiErr)
	}
	if failed.Status != "failed" || failed.ErrorPoint == nil {
		t.Fatalf("round should be failed with error point: %+v", failed)
	}
	ep := failed.ErrorPoint
	if ep.Reason == "" || ep.Coordinate == "" || !strings.Contains(ep.Coordinate, "links/link-a") {
		t.Fatalf("error point must carry reason and coordinate: %+v", ep)
	}
	if op.ErrorPoint == nil || op.SourceVersion != "v7" || op.Status != "error" {
		t.Fatalf("ledger error row must stamp source version and error point: %+v", op)
	}

	rec, apiErr := m.Recover(r.ID, RecoverRequest{Strategy: "retry"})
	if apiErr != nil {
		t.Fatalf("recover failed: %v", apiErr)
	}
	if rec.Status != "running" || len(rec.Recovery) != 1 || rec.Recovery[0].FromSeq != 2 {
		t.Fatalf("recovery record wrong: %+v", rec.Recovery)
	}

	retryRound, _, apiErr := m.SubmitOp(r.ID, OpRequest{Seq: 2, Attempt: 2, SourceVersion: "v7-draft#1", Observation: matchingObservation()})
	if apiErr != nil {
		t.Fatalf("retry after fail-once should succeed: %v", apiErr)
	}
	if retryRound.ErrorPoint != nil {
		t.Fatalf("error point should clear after successful retry")
	}
	for _, seq := range []int{3} {
		if _, _, apiErr := m.SubmitOp(r.ID, OpRequest{Seq: seq, SourceVersion: "v7", Observation: matchingObservation()}); apiErr != nil {
			t.Fatalf("seq%d should succeed: %v", seq, apiErr)
		}
	}
	done, _ := m.GetRound(r.ID)
	if done.Status != "recovered" {
		t.Fatalf("round should end recovered, got %s", done.Status)
	}

	ledger := m.Ledger()
	var errorRows, okRows int
	for _, row := range ledger {
		if row.SourceVersion == "" {
			t.Fatalf("every ledger row needs sourceVersion: %+v", row)
		}
		if row.Status == "error" {
			errorRows++
			if row.ErrorPoint == nil || row.ErrorPoint.Reason == "" {
				t.Fatalf("error row needs errorPoint: %+v", row)
			}
		}
		if row.Status == "ok" {
			okRows++
			if row.ErrorPoint != nil {
				t.Fatalf("ok row must have null errorPoint: %+v", row)
			}
		}
		if len(row.Context.Filters.Kinds) != 3 || row.Context.Selection.ObjectID != "btn-a" {
			t.Fatalf("op must snapshot selection/filter context: %+v", row.Context)
		}
	}
	if errorRows != 1 || okRows != 3 {
		t.Fatalf("ledger rows wrong: error=%d ok=%d (retry adds one ok for seq2)", errorRows, okRows)
	}
}

func TestPersistentFaultKeepsFailingAfterRecovery(t *testing.T) {
	m := testManager()
	r := m.CreateRound(CreateRequest{
		Filters:       Filters{Kinds: []string{"button", "link", "composite"}, FocusableOnly: true},
		SourceVersion: "v1",
		DelayMS:       0,
		Fault:         &FaultConfig{Mode: "always", AtSeq: 1, Code: "UPSTREAM_TIMEOUT", Reason: "mock 上游延迟后超时"},
	})
	if _, _, apiErr := m.SubmitOp(r.ID, OpRequest{Seq: 1}); apiErr == nil || apiErr.Code != "UPSTREAM_TIMEOUT" {
		t.Fatalf("expected persistent fault: %+v", apiErr)
	}
	if _, apiErr := m.Recover(r.ID, RecoverRequest{Strategy: "retry"}); apiErr != nil {
		t.Fatal(apiErr)
	}
	_, op, apiErr := m.SubmitOp(r.ID, OpRequest{Seq: 1, Attempt: 2})
	if apiErr == nil {
		t.Fatal("always fault should fail the retry too")
	}
	if op.Attempt != 2 || op.ErrorPoint.Attempt != 2 {
		t.Fatalf("attempt should be recorded as 2: %+v", op)
	}
}

func TestSkipRecoveryCompletesRound(t *testing.T) {
	m := testManager()
	r := m.CreateRound(CreateRequest{
		Filters:       Filters{Kinds: []string{"button", "link", "composite"}, FocusableOnly: true},
		SourceVersion: "v1",
		DelayMS:       0,
		Fault:         &FaultConfig{Mode: "fail-once", AtSeq: 2, Code: "FOCUS_RING_OCCLUDED", Reason: "遮挡"},
	})
	m.SubmitOp(r.ID, OpRequest{Seq: 1, Observation: matchingObservation()})
	if _, _, apiErr := m.SubmitOp(r.ID, OpRequest{Seq: 2}); apiErr == nil {
		t.Fatal("expected fault at seq2")
	}
	if _, apiErr := m.Recover(r.ID, RecoverRequest{Strategy: "skip"}); apiErr != nil {
		t.Fatal(apiErr)
	}
	m.SubmitOp(r.ID, OpRequest{Seq: 3, Observation: matchingObservation()})
	done, _ := m.GetRound(r.ID)
	if done.Status != "recovered" {
		t.Fatalf("skip should resolve round, got %s", done.Status)
	}
	var skipped bool
	for _, op := range done.Ops {
		if op.Kind == "skip" && op.Status == "skipped" && op.Seq == 2 {
			skipped = true
		}
	}
	if !skipped {
		t.Fatal("missing skip ledger row")
	}
}

func TestDiffsCarrySourceVersionAndTodoCoordinates(t *testing.T) {
	m := testManager()
	r := m.CreateRound(CreateRequest{
		Filters:       Filters{Kinds: []string{"link"}, FocusableOnly: true},
		SourceVersion: "v9",
		Mode:          theme.ModeLight,
		Outline:       theme.Outline{Color: "#0969da", Width: 3, Style: "solid", Offset: 2},
		DelayMS:       0,
		Fault:         &FaultConfig{Mode: "off"},
	})
	obs := &Observation{Focused: true, OutlineColor: "#cccccc", OutlineWidth: 2, OutlineStyle: "dashed", OutlineOffset: 0, RatioSurface: 1.6, OcclusionPct: 32}
	round, _, apiErr := m.SubmitOp(r.ID, OpRequest{Seq: 1, SourceVersion: "v9", Observation: obs})
	if apiErr != nil {
		t.Fatal(apiErr)
	}
	if len(round.Diffs) < 4 {
		t.Fatalf("expected mismatch/contrast/occlusion diffs, got %d: %+v", len(round.Diffs), round.Diffs)
	}
	kinds := map[string]bool{}
	for _, d := range round.Diffs {
		kinds[d.Kind] = true
		if d.Source.Version != "v9" || d.Source.Type != "theme-version" || d.Source.Token == "" || d.Source.RoundID != r.ID {
			t.Fatalf("diff source must carry version/token/round: %+v", d.Source)
		}
		if d.Todo.Coordinate == "" || d.Todo.Selector == "" || d.Todo.TargetID != "link-a" || d.Todo.Section != "links" {
			t.Fatalf("diff todo must carry coordinate/selector: %+v", d.Todo)
		}
		if !strings.HasPrefix(d.Todo.Coordinate, "links/link-a/") {
			t.Fatalf("todo coordinate wrong shape: %s", d.Todo.Coordinate)
		}
		if d.ID == "" || d.Message == "" {
			t.Fatalf("diff needs id and message: %+v", d)
		}
	}
	for _, want := range []string{"outline-color-mismatch", "contrast-below-3", "ring-occluded", "outline-width-mismatch"} {
		if !kinds[want] {
			t.Fatalf("missing diff kind %s; have %v", want, kinds)
		}
	}
}

func TestUnknownSeqAndRound(t *testing.T) {
	m := testManager()
	r := m.CreateRound(CreateRequest{Filters: Filters{Kinds: []string{"link"}}, DelayMS: 0})
	if _, _, apiErr := m.SubmitOp(r.ID, OpRequest{Seq: 99}); apiErr == nil || apiErr.Code != "UNKNOWN_SEQ" {
		t.Fatalf("expected UNKNOWN_SEQ, got %+v", apiErr)
	}
	if _, _, apiErr := m.SubmitOp("nope", OpRequest{Seq: 1}); apiErr == nil || apiErr.Code != "ROUND_NOT_FOUND" {
		t.Fatalf("expected ROUND_NOT_FOUND, got %+v", apiErr)
	}
	if _, apiErr := m.Recover(r.ID, RecoverRequest{}); apiErr == nil || apiErr.Code != "ROUND_NOT_FAILED" {
		t.Fatalf("recover on running round should conflict, got %+v", apiErr)
	}
}
