package guard

import (
	"path/filepath"
	"testing"
)

func TestScenarioPlayerReturnsRecordsInCallOrderAndSwitches(t *testing.T) {
	registry := NewScenarioRegistry()
	if len(registry.List()) != 6 {
		t.Fatalf("scenarios = %d, want 6", len(registry.List()))
	}
	player := NewScriptPlayer(registry)

	first, ok := player.Next()
	if !ok || first.Order != 1 || first.Action != "scenario.start" {
		t.Fatalf("first record wrong: %+v ok=%v", first, ok)
	}
	normal := registry.scenarios[ScenarioNormal]
	for i := 2; i <= len(normal.Records); i++ {
		record, ok := player.Next()
		if !ok || record.Order != i {
			t.Fatalf("record %d: got %+v ok=%v", i, record, ok)
		}
	}
	if _, ok := player.Next(); ok {
		t.Fatal("script must be exhausted after its last record")
	}

	switched, err := player.Switch(ScenarioCancelResume)
	if err != nil {
		t.Fatal(err)
	}
	if player.CurrentName() != ScenarioCancelResume || player.Cursor() != 0 {
		t.Fatal("switch must reset cursor to the first record")
	}
	next, ok := player.Next()
	// The cancel-resume script opens directly with the task creation record.
	if !ok || next.Order != 1 || next.Action != "task.create" {
		t.Fatalf("post-switch first record wrong: %+v ok=%v", next, ok)
	}
	if switched.Name != ScenarioCancelResume || len(switched.Records) < 8 {
		t.Fatalf("cancel-resume scenario incomplete: %+v", switched)
	}
	if _, err := player.Switch("does-not-exist"); err == nil {
		t.Fatal("unknown scenario must error")
	}
}

func TestTaskCancelKeepsIdentityStampedStagedRecordsAndResumes(t *testing.T) {
	engine := newTestEngine(t)
	task := engine.CreateTask("measure", 4)
	if task.ID == "" || task.Status != TaskRunning {
		t.Fatalf("create task wrong: %+v", task)
	}

	advanced, err := engine.AdvanceTask(task.ID, 2)
	if err != nil {
		t.Fatal(err)
	}
	if advanced.Cursor != 2 || len(advanced.Staged) != 2 {
		t.Fatalf("advance wrong: cursor=%d staged=%d", advanced.Cursor, len(advanced.Staged))
	}
	for _, record := range advanced.Staged {
		if record.TaskID != task.ID {
			t.Fatalf("staged record %d lacks task identity: %q != %q", record.Seq, record.TaskID, task.ID)
		}
	}

	canceled, err := engine.CancelTask(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if canceled.Status != TaskCanceled || canceled.CanceledAt == nil {
		t.Fatalf("cancel wrong: %+v", canceled)
	}
	if len(canceled.Staged) != 2 {
		t.Fatalf("cancel must retain staged records, got %d", len(canceled.Staged))
	}
	for _, record := range canceled.Staged {
		if record.TaskID != task.ID {
			t.Fatal("retained staged records must keep task identity")
		}
	}

	// Canceling again is idempotent and keeps the records.
	again, err := engine.CancelTask(task.ID)
	if err != nil || again.Status != TaskCanceled || len(again.Staged) != 2 {
		t.Fatalf("idempotent cancel wrong: task=%+v err=%v", again, err)
	}

	// Staging while canceled must be rejected until resume.
	if _, err := engine.StageTask(task.ID, "checkpoint", []map[string]any{{"x": 1}}); err == nil {
		t.Fatal("staging into a canceled task must fail")
	}
	if _, err := engine.ResumeTask("missing-task"); err == nil {
		t.Fatal("resume unknown task must fail")
	}

	resumed, err := engine.ResumeTask(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if resumed.Status != TaskRunning || resumed.ResumedAt == nil || resumed.Cursor != 2 {
		t.Fatalf("resume wrong: %+v", resumed)
	}
	if _, err := engine.ResumeTask(task.ID); err == nil {
		t.Fatal("resuming a running task must fail")
	}

	third, err := engine.AdvanceTask(task.ID, 1)
	if err != nil {
		t.Fatal(err)
	}
	if third.Cursor != 3 {
		t.Fatalf("cursor after resume advance = %d, want 3", third.Cursor)
	}
	completed, err := engine.AdvanceTask(task.ID, 5)
	if err != nil {
		t.Fatal(err)
	}
	if completed.Status != TaskCompleted || completed.Cursor != 4 || len(completed.Staged) != 4 {
		t.Fatalf("completion wrong: %+v", completed)
	}
	for _, record := range completed.Staged {
		if record.TaskID != task.ID {
			t.Fatalf("post-resume record identity changed: %q", record.TaskID)
		}
	}

	view := StagedViewOf(completed)
	if view.TaskID != task.ID || len(view.Records) != 4 {
		t.Fatalf("staged view wrong: %+v", view)
	}

	actions := map[string]bool{}
	for _, record := range engine.Recorder().Snapshot() {
		actions[record.Action] = true
	}
	for _, want := range []string{"task.created", "task.advanced", "task.canceled", "task.resumed", "task.completed"} {
		if !actions[want] {
			t.Errorf("log missing task action %q", want)
		}
	}
}

func TestFileTaskStoreSurvivesRestartAndResumes(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state", "tasks.json")

	storeA, err := NewFileTaskStore(path)
	if err != nil {
		t.Fatal(err)
	}
	task := storeA.Create("measure", 3, 1)
	if _, err := storeA.Advance(task.ID, 1); err != nil {
		t.Fatal(err)
	}
	if _, err := storeA.Cancel(task.ID); err != nil {
		t.Fatal(err)
	}

	// Reopen the store as if the server restarted.
	storeB, err := NewFileTaskStore(path)
	if err != nil {
		t.Fatal(err)
	}
	restored, err := storeB.Get(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if restored.Status != TaskCanceled || len(restored.Staged) != 1 || restored.Staged[0].TaskID != task.ID {
		t.Fatalf("durable task state wrong: %+v", restored)
	}
	if _, err := storeB.Resume(task.ID); err != nil {
		t.Fatal(err)
	}
	finished, err := storeB.Advance(task.ID, 2)
	if err != nil {
		t.Fatal(err)
	}
	if finished.Status != TaskCompleted || len(finished.Staged) != 3 {
		t.Fatalf("resumed durable task wrong: %+v", finished)
	}

	storeC, err := NewFileTaskStore(path)
	if err != nil {
		t.Fatal(err)
	}
	again, err := storeC.Get(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if again.Status != TaskCompleted || len(again.Staged) != 3 {
		t.Fatalf("final persisted state wrong: %+v", again)
	}
}

func TestRecorderKeepsCallOrderAndCursor(t *testing.T) {
	rec := NewRecorder()
	first := rec.Add(Record{Kind: "http", Action: "a"})
	second := rec.Add(Record{Kind: "event", Action: "b"})
	third := rec.Add(Record{Kind: "http", Action: "c"})
	if first.Seq != 1 || second.Seq != 2 || third.Seq != 3 {
		t.Fatalf("seq order wrong: %d %d %d", first.Seq, second.Seq, third.Seq)
	}
	got := rec.After(1, "", "", 0)
	if len(got) != 2 || got[0].Action != "b" || got[1].Action != "c" {
		t.Fatalf("After(1) wrong: %+v", got)
	}
	httpOnly := rec.After(0, "http", "", 0)
	if len(httpOnly) != 2 {
		t.Fatalf("kind filter wrong: %d", len(httpOnly))
	}
	if last := rec.LastAction("b"); last == nil || last.Seq != 2 {
		t.Fatal("LastAction wrong")
	}
}
