package marker

import (
	"strings"
	"testing"

	"readingmarker/internal/document"
)

func newSeededStore(t *testing.T) *Store {
	t.Helper()
	store := NewStore(document.SeedDocument())
	LoadSeed(store)
	return store
}

func TestSeedSummaryCounts(t *testing.T) {
	store := newSeededStore(t)
	rows, overall := store.Summarize()
	if overall.Total != 25 || overall.Read != 5 || overall.Skipped != 2 || overall.Review != 3 || overall.Unmarked != 15 {
		t.Fatalf("overall = %+v", overall)
	}
	if overall.ReadPercent != 20 || overall.HandledPercent != 40 {
		t.Fatalf("percentages = read %v handled %v", overall.ReadPercent, overall.HandledPercent)
	}
	if len(rows) != 5 || rows[0].Total != 5 || rows[0].Read != 2 || rows[0].Skipped != 1 {
		t.Fatalf("chapter rows = %+v", rows)
	}
}

func TestDeleteMarkedParagraphMovesToPending(t *testing.T) {
	store := newSeededStore(t)
	if mark, ok := store.Mark("p-ch1-03"); !ok || mark.Status != StatusSkipped {
		t.Fatalf("seed p-ch1-03 mark = %+v ok=%v", mark, ok)
	}
	if _, err := store.ApplyDocumentOps([]document.Op{{Type: "delete", ParagraphID: "p-ch1-03"}}); err != nil {
		t.Fatal(err)
	}
	if _, ok := store.Mark("p-ch1-03"); ok {
		t.Fatal("deleted paragraph mark should leave active marks")
	}
	pending := store.Pending()
	if len(pending) != 1 || pending[0].ParagraphID != "p-ch1-03" || pending[0].Reason != "document-deleted" {
		t.Fatalf("pending = %+v", pending)
	}
}

func TestImportLegacyRemapsFingerprintAndOrphans(t *testing.T) {
	store := newSeededStore(t)
	doc := store.Document()
	uniqueText := doc.Paragraphs[12].Text
	report, pending, err := store.ImportLegacy([]document.LegacyReference{
		{ID: "legacy:fp-1001", Status: "read", Text: uniqueText, Note: "指纹重定位"},
		{ID: "legacy:lost-9001", Status: "review", Text: "不存在的旧段落内容"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if report.Remapped != 1 || report.Orphaned != 1 {
		t.Fatalf("report = %+v", report)
	}
	mark, ok := store.Mark("p-ch3-03")
	if !ok || mark.Status != StatusRead || mark.Source.Kind != "import" {
		t.Fatalf("remapped mark = %+v ok=%v", mark, ok)
	}
	if len(pending) != 1 || pending[0].ParagraphID != "legacy:lost-9001" {
		t.Fatalf("pending = %+v", pending)
	}
}

func TestSessionMergeProtectsDraftAndCommit(t *testing.T) {
	store := newSeededStore(t)
	session, err := store.BeginSession()
	if err != nil {
		t.Fatal(err)
	}
	_, err = store.TouchDraft(session.ID, "p-ch1-02", Draft{Status: StatusReview, Note: "我的编辑"})
	if err != nil {
		t.Fatal(err)
	}
	conflict, err := store.BackgroundMerge(MergeRequest{
		SessionID:   session.ID,
		ParagraphID: "p-ch1-02",
		Editor:      Draft{Status: StatusReview, Note: "我的编辑"},
		Incoming:    MergeChange{Status: StatusSkipped, Note: "后台值", Source: Source{Kind: "background-merge"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(conflict.Reason, "status") {
		t.Fatalf("conflict reason = %q", conflict.Reason)
	}
	draft, ok := store.ProtectiveDraft(session.ID, "p-ch1-02")
	if !ok || draft.Status != StatusReview || draft.Note != "我的编辑" {
		t.Fatalf("editor draft was changed by merge: %+v ok=%v", draft, ok)
	}
	if _, err := store.ResolveConflict(conflict.ID, "editor"); err != nil {
		t.Fatal(err)
	}
	committedSession, marks, err := store.CommitSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(marks) != 1 || marks[0].ParagraphID != "p-ch1-02" || marks[0].Status != StatusReview || marks[0].Note != "我的编辑" {
		t.Fatalf("committed marks = %+v", marks)
	}
	if len(committedSession.Drafts) != 0 {
		t.Fatalf("drafts after commit = %+v", committedSession.Drafts)
	}
	mark, _ := store.Mark("p-ch1-02")
	if mark.Status != StatusReview || len(mark.History) < 2 {
		t.Fatalf("final mark = %+v", mark)
	}
}

func TestCheckpointRollbackRestoresMarks(t *testing.T) {
	store := newSeededStore(t)
	checkpoint, err := store.CreateCheckpoint("测试检查点")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.SetMark("p-ch1-01", StatusReview, ManualSource("test", "临时改动"), "rollback test"); err != nil {
		t.Fatal(err)
	}
	changed, _ := store.Mark("p-ch1-01")
	if changed.Status != StatusReview {
		t.Fatalf("pre-rollback status = %s", changed.Status)
	}
	if _, _, err := store.RollbackCheckpoint(checkpoint.ID); err != nil {
		t.Fatal(err)
	}
	restored, ok := store.Mark("p-ch1-01")
	if !ok || restored.Status != StatusRead || restored.Note != "开篇问题清晰" {
		t.Fatalf("restored mark = %+v ok=%v", restored, ok)
	}
	if len(store.Rollbacks()) != 1 {
		t.Fatal("rollback record missing")
	}
}

func TestApplyRunIsIdempotent(t *testing.T) {
	store := newSeededStore(t)
	run := &Run{
		Kind: "simulator",
		Results: []*BranchResult{{
			BranchID: "branch-test",
			Name:     "测试分支",
			State:    "success",
			Items:    []BranchItem{{ParagraphID: "p-ch2-01", Status: StatusRead}},
		}},
	}
	saved, err := store.SaveRun(run)
	if err != nil {
		t.Fatal(err)
	}
	first, err := store.ApplyRun(saved.ID)
	if err != nil {
		t.Fatal(err)
	}
	if first.Results[0].Applied != 1 {
		t.Fatalf("applied = %d", first.Results[0].Applied)
	}
	second, err := store.ApplyRun(saved.ID)
	if err != nil {
		t.Fatal(err)
	}
	if second.Results[0].Applied != 1 || second.Results[0].Skipped != 1 {
		t.Fatalf("replay counts applied=%d skipped=%d", second.Results[0].Applied, second.Results[0].Skipped)
	}
	if ids := FailedBranchIDs(&Run{Results: []*BranchResult{{BranchID: "b1", State: "failed"}, {BranchID: "b2", State: "success"}}}); len(ids) != 1 || ids[0] != "b1" {
		t.Fatalf("failed ids = %v", ids)
	}
}
