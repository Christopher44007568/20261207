package document

import (
	"testing"
)

func TestSeedDocumentHasStableIdentities(t *testing.T) {
	doc := SeedDocument()
	if len(doc.Chapters) != 5 {
		t.Fatalf("chapters = %d, want 5", len(doc.Chapters))
	}
	if len(doc.Paragraphs) != 25 {
		t.Fatalf("paragraphs = %d, want 25", len(doc.Paragraphs))
	}
	if got := doc.Paragraphs[1].ID; got != "p-ch1-02" {
		t.Fatalf("second paragraph id = %q, want p-ch1-02", got)
	}
	for _, paragraph := range doc.Paragraphs {
		if paragraph.Fingerprint != Fingerprint(paragraph.Text) {
			t.Fatalf("fingerprint not recomputed for %s", paragraph.ID)
		}
	}
}

func TestApplyInsertDeletePreservesIdentityOrder(t *testing.T) {
	doc := SeedDocument()
	originalMark := "p-ch1-02"
	if _, ok := doc.Paragraph(originalMark); !ok {
		t.Fatal("seed paragraph missing")
	}
	nextID := func(chapterID string) string { return "p-ch1-new-1" }
	err := doc.ApplyOps([]Op{{
		Type:             "insert",
		ChapterID:        "ch1",
		AfterParagraphID: "p-ch1-02",
		Text:             "新插入的段落，身份独立。",
	}}, nextID)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := doc.Paragraph("p-ch1-new-1"); !ok {
		t.Fatal("inserted paragraph missing")
	}
	if index := doc.paragraphIndex("p-ch1-02"); index+1 != doc.paragraphIndex("p-ch1-new-1") {
		t.Fatalf("insert position = %d after p-ch1-02 at %d", doc.paragraphIndex("p-ch1-new-1"), index)
	}
	if _, ok := doc.Paragraph("p-ch1-02"); !ok {
		t.Fatal("existing identity disappeared after insert")
	}

	err = doc.ApplyOps([]Op{{Type: "delete", ParagraphID: "p-ch1-03"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := doc.Paragraph("p-ch1-03"); ok {
		t.Fatal("deleted paragraph still present")
	}
	if len(doc.Paragraphs) != 25 {
		t.Fatalf("paragraphs = %d, want 25 after insert and delete", len(doc.Paragraphs))
	}
}

func TestPlanLegacyRemap(t *testing.T) {
	doc := SeedDocument()
	uniqueText := doc.Paragraphs[12].Text
	report := PlanLegacyRemap(doc, []LegacyReference{
		{ID: "p-ch2-02", Status: "read"},
		{ID: "legacy-fp", Status: "review", Text: uniqueText},
		{ID: "legacy-lost", Status: "skipped", Text: "一段不存在的旧内容"},
	})
	if report.Kept != 1 || report.Remapped != 1 || report.Orphaned != 1 {
		t.Fatalf("counts kept=%d remapped=%d orphaned=%d", report.Kept, report.Remapped, report.Orphaned)
	}
	byLegacy := map[string]RemapItem{}
	for _, item := range report.Items {
		byLegacy[item.LegacyID] = item
	}
	if byLegacy["p-ch2-02"].ToID != "p-ch2-02" || byLegacy["p-ch2-02"].Kind != "kept" {
		t.Fatalf("exact identity remap wrong: %+v", byLegacy["p-ch2-02"])
	}
	if byLegacy["legacy-fp"].ToID != "p-ch3-03" || byLegacy["legacy-fp"].Kind != "remapped" {
		t.Fatalf("fingerprint remap wrong: %+v", byLegacy["legacy-fp"])
	}
	if byLegacy["legacy-lost"].Reason != "fingerprint-not-found" {
		t.Fatalf("orphan reason = %q", byLegacy["legacy-lost"].Reason)
	}
}

func TestPlanLegacyRemapAmbiguous(t *testing.T) {
	doc := &Document{
		Chapters: []Chapter{{ID: "ch1", Title: "第一章", Order: 1}},
		Paragraphs: []Paragraph{
			{ID: "p-a", ChapterID: "ch1", Text: "相同内容", Fingerprint: Fingerprint("相同内容")},
			{ID: "p-b", ChapterID: "ch1", Text: "相同内容", Fingerprint: Fingerprint("相同内容")},
		},
	}
	report := PlanLegacyRemap(doc, []LegacyReference{{ID: "legacy-ambiguous", Text: "相同内容"}})
	if report.Orphaned != 1 || len(report.Items[0].Candidates) != 2 {
		t.Fatalf("ambiguous report = %+v", report)
	}
}
