package document

import (
	"strings"
	"time"
)

type LegacyReference struct {
	ID          string `json:"id"`
	ParagraphID string `json:"paragraphId,omitempty"`
	Status      string `json:"status"`
	Text        string `json:"text,omitempty"`
	Fingerprint string `json:"fingerprint,omitempty"`
	Note        string `json:"note,omitempty"`
}

func PlanLegacyRemap(doc *Document, references []LegacyReference) RemapReport {
	report := RemapReport{Generated: time.Now(), Items: make([]RemapItem, 0, len(references))}
	for _, reference := range references {
		item := RemapItem{
			Kind:     "orphaned",
			LegacyID: reference.ID,
			Status:   reference.Status,
			Preview:  Preview(reference.Text, 80),
		}

		exactID := reference.ParagraphID
		if exactID == "" && strings.HasPrefix(reference.ID, "p-") {
			exactID = reference.ID
		}
		if exactID != "" {
			if paragraph, ok := doc.Paragraph(exactID); ok {
				item.Kind = "kept"
				item.FromID = exactID
				item.ToID = paragraph.ID
				item.ParagraphID = paragraph.ID
				item.Reason = "paragraph-id"
				report.Kept++
				report.Items = append(report.Items, item)
				continue
			}
		}

		fingerprint := reference.Fingerprint
		if fingerprint == "" && strings.TrimSpace(reference.Text) != "" {
			fingerprint = Fingerprint(reference.Text)
		}
		candidates := FindFingerprintCandidates(doc, fingerprint)
		if len(candidates) == 1 {
			item.Kind = "remapped"
			item.FromID = reference.ID
			item.ToID = candidates[0].ParagraphID
			item.ParagraphID = candidates[0].ParagraphID
			item.Reason = "fingerprint-unique"
			report.Remapped++
			report.Items = append(report.Items, item)
			continue
		}

		item.Candidates = candidates
		if len(candidates) > 1 {
			item.Reason = "fingerprint-ambiguous"
		} else {
			item.Reason = "fingerprint-not-found"
		}
		report.Orphaned++
		report.Items = append(report.Items, item)
	}
	return report
}

func PlanDocumentRemap(oldDocument, newDocument *Document) RemapReport {
	report := RemapReport{Generated: time.Now(), Items: make([]RemapItem, 0)}
	if oldDocument == nil || newDocument == nil {
		return report
	}
	oldIndex := oldDocument.Index()
	newIndex := newDocument.Index()
	for id, paragraph := range newIndex {
		if oldParagraph, ok := oldIndex[id]; ok {
			kind := "kept"
			reason := "identity-preserved"
			if oldParagraph.Fingerprint != paragraph.Fingerprint {
				kind = "updated"
				reason = "content-updated"
			}
			report.Kept++
			report.Items = append(report.Items, RemapItem{
				Kind: kind, ParagraphID: id, FromID: id, ToID: id, Reason: reason,
			})
		} else {
			report.New++
			report.Items = append(report.Items, RemapItem{
				Kind: "new", ParagraphID: id, ToID: id, Reason: "inserted", Preview: Preview(paragraph.Text, 80),
			})
		}
	}
	for id, paragraph := range oldIndex {
		if _, ok := newIndex[id]; ok {
			continue
		}
		report.Orphaned++
		report.Items = append(report.Items, RemapItem{
			Kind: "orphaned", ParagraphID: id, FromID: id, Reason: "deleted", Preview: Preview(paragraph.Text, 80),
		})
	}
	return report
}
