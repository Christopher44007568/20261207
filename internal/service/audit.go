package service

import (
	"sort"

	"github.com/local/multitab-audit/internal/store"
)

type AuditFilter struct {
	Category      string
	DisagreedOnly bool
}

// Audit builds the per-record audit view. Filters only narrow visibility:
// hidden items keep every choice, adjudication and disagreement untouched.
func (s *Service) Audit(batchID string, filter AuditFilter) ([]AuditItem, error) {
	s.store.RLock()
	defer s.store.RUnlock()
	batch, err := s.mustBatch(batchID)
	if err != nil {
		return nil, err
	}

	var windows []*store.Window
	for _, window := range s.store.Snapshot().Windows {
		if window.BatchID == batchID {
			windows = append(windows, window)
		}
	}
	sort.Slice(windows, func(i, j int) bool { return windows[i].ID < windows[j].ID })

	items := make([]AuditItem, 0, len(batch.Records))
	for _, rec := range batch.Records {
		item := AuditItem{
			RecordID:     rec.ID,
			Content:      rec.Content,
			BaseCategory: rec.Category,
			MergeStatus:  s.mergeStatusFor(batchID, rec.ID),
			Pending:      true,
		}
		categorySet := map[string]bool{}
		for _, window := range windows {
			c, ver, ok := s.currentChoice(window.ID, rec.ID)
			if !ok {
				continue
			}
			item.Pending = false
			categorySet[c.Category] = true
			item.Choices = append(item.Choices, ChoiceView{
				WindowID: window.ID,
				Window:   window.Name,
				Category: c.Category,
				Evidence: c.Evidence,
				Version:  ver,
				Online:   window.Online,
			})
		}
		item.Disagreement = len(categorySet) > 1
		if adj := s.adjudication(batchID, rec.ID); adj != nil {
			item.Adjudication = &AdjudicationView{
				Action:    adj.Action,
				Category:  adj.Category,
				Source:    adj.Source,
				Reason:    adj.Reason,
				UpdatedAt: adj.UpdatedAt,
			}
		}
		if !s.visible(item, filter) {
			continue
		}
		items = append(items, item)
	}
	return items, nil
}

func (s *Service) visible(item AuditItem, filter AuditFilter) bool {
	if filter.DisagreedOnly && !item.Disagreement {
		return false
	}
	if filter.Category == "" {
		return true
	}
	// The filter matches any window's chosen category or the record's base
	// category; it never decides whether hidden items are accepted or rejected.
	if item.BaseCategory == filter.Category {
		return true
	}
	for _, choice := range item.Choices {
		if choice.Category == filter.Category {
			return true
		}
	}
	return false
}

func (s *Service) latestDraft(batchID string) *store.MergeDraft {
	var latest *store.MergeDraft
	for _, draft := range s.store.Snapshot().MergeDrafts {
		if draft.BatchID != batchID {
			continue
		}
		if latest == nil || draft.CreatedAt.After(latest.CreatedAt) {
			latest = draft
		}
	}
	return latest
}
