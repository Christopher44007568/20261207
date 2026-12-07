package marker

import (
	"fmt"
	"sort"
	"strings"

	"readingmarker/internal/document"
)

func (s *Store) newParagraphIDLocked(chapterID string) string {
	s.seq++
	chapterNumber := 0
	for _, chapter := range s.doc.Chapters {
		if chapter.ID == chapterID {
			chapterNumber = chapter.Order
			break
		}
	}
	if chapterNumber == 0 {
		chapterNumber = len(s.doc.Chapters) + 1
	}
	return fmt.Sprintf("p-ch%d-x%d", chapterNumber, s.seq)
}

func (s *Store) applyLocked(paragraphID string, status Status, source Source, note string) (*Mark, error) {
	paragraph, ok := s.doc.Paragraph(paragraphID)
	if !ok {
		return nil, ErrParagraphUnknown
	}
	if !status.Valid() || status == StatusUnmarked {
		return nil, fmt.Errorf("%w: %q", ErrUnknownStatus, status)
	}
	now := s.nowLocked()
	previous := s.marks[paragraphID]
	from := StatusUnmarked
	revision := 1
	history := []HistoryEvent{}
	if previous != nil {
		from = previous.Status
		revision = previous.Revision + 1
		history = append(history, previous.History...)
	}
	history = append(history, HistoryEvent{
		At:     now,
		From:   from,
		To:     status,
		Source: source,
		Note:   note,
	})
	mark := &Mark{
		ParagraphID: paragraphID,
		Status:      status,
		Source:      source,
		UpdatedAt:   now,
		Revision:    revision,
		Fingerprint: paragraph.Fingerprint,
		Note:        note,
		History:     history,
	}
	s.marks[paragraphID] = mark
	s.revision++
	clone := cloneMark(mark)
	return &clone, nil
}

func (s *Store) SetMark(paragraphID string, status Status, source Source, note string) (*Mark, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.applyLocked(paragraphID, status, source, note)
}

type MarkInput struct {
	ParagraphID string `json:"paragraphId"`
	Status      Status `json:"status"`
	Note        string `json:"note,omitempty"`
	Source      Source `json:"source,omitempty"`
}

func (s *Store) BatchSetMarks(inputs []MarkInput) ([]*Mark, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, input := range inputs {
		if _, ok := s.doc.Paragraph(input.ParagraphID); !ok {
			return nil, ErrParagraphUnknown
		}
		if !input.Status.Valid() || input.Status == StatusUnmarked {
			return nil, fmt.Errorf("%w: %q", ErrUnknownStatus, input.Status)
		}
	}
	result := make([]*Mark, 0, len(inputs))
	for _, input := range inputs {
		source := input.Source
		if source.Kind == "" {
			source = ManualSource("batch", "批量手工标记")
		}
		mark, err := s.applyLocked(input.ParagraphID, input.Status, source, input.Note)
		if err != nil {
			return nil, err
		}
		result = append(result, mark)
	}
	return result, nil
}

func (s *Store) ApplyDocumentOps(ops []document.Op) (*document.RemapReport, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	oldDocument := s.doc.Clone()
	if err := s.doc.ApplyOps(ops, s.newParagraphIDLocked); err != nil {
		return nil, err
	}
	report := document.PlanDocumentRemap(oldDocument, s.doc)
	for id, mark := range s.marks {
		if paragraph, ok := s.doc.Paragraph(id); ok {
			mark.Fingerprint = paragraph.Fingerprint
			continue
		}
		preview := ""
		if oldParagraph, exists := oldDocument.Paragraph(id); exists {
			preview = document.Preview(oldParagraph.Text, 80)
		}
		s.moveMarkToPendingLocked(id, "document-deleted", preview)
	}
	return &report, nil
}

func (s *Store) moveMarkToPendingLocked(paragraphID, reason, preview string) *PendingItem {
	mark, ok := s.marks[paragraphID]
	if !ok {
		return nil
	}
	itemID := s.nextIDLocked("pending")
	item := &PendingItem{
		ID:          itemID,
		ParagraphID: paragraphID,
		Status:      mark.Status,
		Source:      mark.Source,
		Note:        mark.Note,
		Preview:     preview,
		Fingerprint: mark.Fingerprint,
		Reason:      reason,
		CreatedAt:   s.nowLocked(),
		History:     append([]HistoryEvent(nil), mark.History...),
	}
	s.pending[itemID] = item
	delete(s.marks, paragraphID)
	return item
}

func (s *Store) ImportLegacy(references []document.LegacyReference) (*document.RemapReport, []*PendingItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	report := document.PlanLegacyRemap(s.doc, references)
	notes := make(map[string]string, len(references))
	for _, reference := range references {
		notes[reference.ID] = reference.Note
	}
	pending := make([]*PendingItem, 0)
	importSource := Source{Kind: "import", Ref: "legacy-v1", Label: "旧版标记导入"}
	for _, item := range report.Items {
		note := notes[item.LegacyID]
		switch item.Kind {
		case "kept", "remapped":
			if _, err := s.applyLocked(item.ToID, Status(item.Status), importSource, note); err != nil {
				return nil, nil, err
			}
		default:
			candidates := make([]PendingCandidate, 0, len(item.Candidates))
			for _, candidate := range item.Candidates {
				candidates = append(candidates, PendingCandidate{
					ParagraphID: candidate.ParagraphID,
					ChapterID:   candidate.ChapterID,
					Preview:     candidate.Preview,
				})
			}
			pendingItem := &PendingItem{
				ID:          s.nextIDLocked("pending"),
				ParagraphID: item.LegacyID,
				Status:      Status(item.Status),
				Source:      importSource,
				Note:        note,
				Preview:     item.Preview,
				Reason:      item.Reason,
				Candidates:  candidates,
				CreatedAt:   s.nowLocked(),
			}
			s.pending[pendingItem.ID] = pendingItem
			pending = append(pending, clonePending(pendingItem))
		}
	}
	return &report, pending, nil
}

func clonePending(item *PendingItem) *PendingItem {
	if item == nil {
		return nil
	}
	clone := *item
	clone.Candidates = append([]PendingCandidate(nil), item.Candidates...)
	clone.History = append([]HistoryEvent(nil), item.History...)
	return &clone
}

func (s *Store) Pending() []*PendingItem {
	s.mu.RLock()
	defer s.mu.RUnlock()
	result := make([]*PendingItem, 0, len(s.pending))
	for _, item := range s.pending {
		result = append(result, clonePending(item))
	}
	sort.SliceStable(result, func(i, j int) bool {
		if result[i].CreatedAt.Equal(result[j].CreatedAt) {
			return result[i].ID < result[j].ID
		}
		return result[i].CreatedAt.Before(result[j].CreatedAt)
	})
	return result
}

func (s *Store) ResolvePending(id, action, targetParagraphID string) (*PendingItem, *Mark, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	item, ok := s.pending[id]
	if !ok {
		return nil, nil, ErrOrphanNotFound
	}
	switch strings.TrimSpace(action) {
	case "discard":
		delete(s.pending, id)
		return clonePending(item), nil, nil
	case "attach":
		if _, ok := s.doc.Paragraph(targetParagraphID); !ok {
			return nil, nil, ErrParagraphUnknown
		}
		mark, err := s.applyLocked(targetParagraphID, item.Status, item.Source, item.Note)
		if err != nil {
			return nil, nil, err
		}
		delete(s.pending, id)
		return clonePending(item), mark, nil
	default:
		return nil, nil, fmt.Errorf("unknown pending resolution %q", action)
	}
}
