package cachepreview

import (
	"crypto/rand"
	"encoding/hex"
	"sort"
	"time"
)

var kindOrder = map[EntryKind]int{
	KindDocument:  0,
	KindThumbnail: 1,
	KindLog:       2,
	KindDraft:     3,
}

// BuildPreview 使用与实时扫描相同的规则构造稳定预览结构。
// imported=true 时状态标记为 imported；普通扫描为 ready。
func BuildPreview(records []IndexRecord, previewID string, now time.Time, imported bool) Preview {
	entries := make([]Entry, 0, len(records))
	for _, record := range records {
		entries = append(entries, classifyRecord(record))
	}
	sortEntries(entries)

	status := PreviewReady
	if imported {
		status = PreviewImported
	}
	if previewID == "" {
		previewID = NewPreviewID()
	}
	return Preview{
		SchemaVersion:    CurrentSchemaVersion,
		PreviewID:        previewID,
		Status:           status,
		GeneratedAt:      now.UTC().Format(time.RFC3339),
		Entries:          entries,
		Categories:       summarizeCategories(entries),
		Selection:        []string{},
		SelectionSummary: SelectionSummary{AffectedFeatures: []string{}, BlockedIDs: []string{}},
	}
}

// NewPreviewID 生成不可预测但无需外部依赖的预览 ID。
func NewPreviewID() string {
	var raw [8]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "pv-" + time.Now().UTC().Format("20060102T150405.000000000")
	}
	return "pv-" + hex.EncodeToString(raw[:])
}

func classifyRecord(record IndexRecord) Entry {
	cost := record.RebuildCost
	if cost == "" {
		cost = kindRebuildCost[record.Kind]
	}
	if cost == "" {
		cost = CostLow
	}

	entry := Entry{
		ID:             record.ID,
		Kind:           record.Kind,
		SizeBytes:      record.SizeBytes,
		SharedWith:     append([]string(nil), record.SharedWith...),
		UsedBy:         append([]string(nil), record.UsedBy...),
		OfflineFeature: record.OfflineFeature,
		RebuildCost:    cost,
		Status:         StatusEligible,
	}

	if len(record.Copies) > 0 {
		entry.Copies = make([]CopyView, 0, len(record.Copies))
		removableSize := int64(0)
		allInUse := true
		for _, copy := range record.Copies {
			copyStatus := StatusEligible
			if len(copy.UsedBy) > 0 || len(record.UsedBy) > 0 {
				copyStatus = StatusInUse
			} else {
				allInUse = false
				removableSize += copy.SizeBytes
			}
			if len(copy.UsedBy) > 0 || len(record.UsedBy) > 0 {
				entry.Copies = append(entry.Copies, CopyView{
					ID: copy.ID, SizeBytes: copy.SizeBytes,
					UsedBy: append([]string(nil), copy.UsedBy...), Status: copyStatus,
				})
			} else {
				entry.Copies = append(entry.Copies, CopyView{
					ID: copy.ID, SizeBytes: copy.SizeBytes, Status: copyStatus,
				})
			}
		}
		if entry.SizeBytes == 0 {
			for _, copy := range record.Copies {
				entry.SizeBytes += copy.SizeBytes
			}
		}
		switch {
		case len(record.UsedBy) > 0 || allInUse:
			entry.Status = StatusInUse
		case removableSize > 0 && len(record.SharedWith) > 0:
			entry.Status = StatusSharedCopy
		case removableSize > 0:
			entry.Status = StatusEligible
		default:
			entry.Status = StatusSharedKept
		}
		return entry
	}

	switch {
	case len(record.UsedBy) > 0:
		entry.Status = StatusInUse
	case len(record.SharedWith) > 0:
		entry.Status = StatusSharedKept
	default:
		entry.Status = StatusEligible
	}
	return entry
}

// ApplySelection 用统一规则过滤请求：使用中/共享保留项进入 blockedIds，
// 只有可清理对象进入 selection；返回的选择与汇总可直接展示。
func ApplySelection(preview Preview, requested []string) Preview {
	byID := make(map[string]Entry, len(preview.Entries))
	parentByCopy := make(map[string]string)
	for _, entry := range preview.Entries {
		byID[entry.ID] = entry
		for _, copy := range entry.Copies {
			parentByCopy[copy.ID] = entry.ID
		}
	}

	selectedSet := make(map[string]struct{})
	blockedSet := make(map[string]struct{})
	for _, requestedID := range requested {
		if entry, ok := byID[requestedID]; ok {
			if isBlockedStatus(entry.Status) {
				blockedSet[entry.ID] = struct{}{}
				continue
			}
			selectedSet[entry.ID] = struct{}{}
			continue
		}
		if parentID, ok := parentByCopy[requestedID]; ok {
			parent := byID[parentID]
			copyBlocked := false
			for _, copy := range parent.Copies {
				if copy.ID == requestedID && copy.Status == StatusInUse {
					copyBlocked = true
				}
			}
			if copyBlocked || isBlockedStatus(parent.Status) {
				blockedSet[parentID] = struct{}{}
			} else {
				selectedSet[parentID] = struct{}{}
			}
		}
	}

	selected := make([]string, 0, len(selectedSet))
	for id := range selectedSet {
		selected = append(selected, id)
	}
	sort.Strings(selected)

	entries := make([]Entry, len(preview.Entries))
	copy(entries, preview.Entries)
	for i := range entries {
		if _, ok := selectedSet[entries[i].ID]; ok {
			entries[i].Status = StatusSelected
		}
	}

	preview.Entries = entries
	preview.Selection = selected
	preview.SelectionSummary = computeSummary(entries, selected, blockedSet)
	return preview
}

func isBlockedStatus(status EntryStatus) bool {
	return status == StatusInUse || status == StatusSharedKept
}

func computeSummary(entries []Entry, selected []string, blockedSet map[string]struct{}) SelectionSummary {
	byID := make(map[string]Entry, len(entries))
	for _, entry := range entries {
		byID[entry.ID] = entry
	}
	summary := SelectionSummary{
		SelectedCount:    len(selected),
		AffectedFeatures: []string{},
		BlockedIDs:       []string{},
		RemovableCopyIDs: []string{},
	}
	featureSet := make(map[string]struct{})
	copySet := make(map[string]struct{})
	for _, id := range selected {
		entry := byID[id]
		summary.ReclaimableBytes += reclaimableSize(entry)
		if entry.OfflineFeature != "" {
			featureSet[entry.OfflineFeature] = struct{}{}
		}
		for _, copy := range entry.Copies {
			if copy.Status != StatusInUse {
				copySet[copy.ID] = struct{}{}
			}
		}
	}
	for feature := range featureSet {
		summary.AffectedFeatures = append(summary.AffectedFeatures, feature)
	}
	sort.Strings(summary.AffectedFeatures)
	for id := range blockedSet {
		summary.BlockedIDs = append(summary.BlockedIDs, id)
	}
	sort.Strings(summary.BlockedIDs)
	for id := range copySet {
		summary.RemovableCopyIDs = append(summary.RemovableCopyIDs, id)
	}
	sort.Strings(summary.RemovableCopyIDs)
	return summary
}

func reclaimableSize(entry Entry) int64 {
	if len(entry.Copies) == 0 {
		return entry.SizeBytes
	}
	var total int64
	for _, copy := range entry.Copies {
		if copy.Status != StatusInUse {
			total += copy.SizeBytes
		}
	}
	return total
}

func summarizeCategories(entries []Entry) []CategorySummary {
	categories := make([]CategorySummary, 0, len(kindOrder))
	for _, kind := range []EntryKind{KindDocument, KindThumbnail, KindLog, KindDraft} {
		category := CategorySummary{
			Kind:          kind,
			RebuildCost:   kindRebuildCost[kind],
			OfflineImpact: []string{},
		}
		impactSeen := make(map[string]struct{})
		for _, entry := range entries {
			if entry.Kind != kind {
				continue
			}
			category.Count++
			category.SizeBytes += entry.SizeBytes
			if entry.OfflineFeature != "" {
				if _, exists := impactSeen[entry.OfflineFeature]; !exists {
					impactSeen[entry.OfflineFeature] = struct{}{}
					category.OfflineImpact = append(category.OfflineImpact, entry.OfflineFeature)
				}
			}
		}
		categories = append(categories, category)
	}
	return categories
}

func sortEntries(entries []Entry) {
	sort.SliceStable(entries, func(i, j int) bool {
		leftOrder, leftOK := kindOrder[entries[i].Kind]
		rightOrder, rightOK := kindOrder[entries[j].Kind]
		if !leftOK {
			leftOrder = 99
		}
		if !rightOK {
			rightOrder = 99
		}
		if leftOrder != rightOrder {
			return leftOrder < rightOrder
		}
		return entries[i].ID < entries[j].ID
	})
}
