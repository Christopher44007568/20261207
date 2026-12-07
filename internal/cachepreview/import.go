package cachepreview

import (
	"encoding/json"
	"fmt"
	"time"
)

// LegacyEntry 兼容历史版本（v1）的条目结构：字段命名不同、缺少重建成本。
type LegacyEntry struct {
	ID             string   `json:"id"`
	Type           string   `json:"type"`
	Bytes          int64    `json:"bytes"`
	SharedRefs     []string `json:"sharedRefs"`
	ActiveRefs     []string `json:"activeRefs"`
	OfflineFeature string   `json:"offlineFeature"`
}

// LegacyPreview 是旧版本缓存清理预览的线上结构。
type LegacyPreview struct {
	SchemaVersion int           `json:"schemaVersion"`
	PreviewID     string        `json:"previewId"`
	GeneratedAt   string        `json:"generatedAt"`
	Items         []LegacyEntry `json:"items"`
	Checked       []string      `json:"checked"`
}

// ImportLegacy 导入或重放旧版预览数据：先迁移字段与版本，再用与实时扫描
// 相同的规则重算状态、分类与汇总，因此导入后展示的状态与真实结果一致。
func ImportLegacy(raw []byte, now time.Time) (Preview, error) {
	var head struct {
		SchemaVersion int `json:"schemaVersion"`
	}
	if err := json.Unmarshal(raw, &head); err != nil {
		return Preview{}, fmt.Errorf("cachepreview: invalid legacy payload: %w", err)
	}

	switch head.SchemaVersion {
	case CurrentSchemaVersion:
		var preview Preview
		if err := json.Unmarshal(raw, &preview); err != nil {
			return Preview{}, fmt.Errorf("cachepreview: invalid preview payload: %w", err)
		}
		return normalizeCurrent(preview, now), nil
	case 1:
		var legacy LegacyPreview
		if err := json.Unmarshal(raw, &legacy); err != nil {
			return Preview{}, fmt.Errorf("cachepreview: invalid v1 payload: %w", err)
		}
		return migrateV1(legacy, now), nil
	default:
		return Preview{}, fmt.Errorf("cachepreview: unsupported schemaVersion %d", head.SchemaVersion)
	}
}

func migrateV1(legacy LegacyPreview, now time.Time) Preview {
	records := make([]IndexRecord, 0, len(legacy.Items))
	for _, item := range legacy.Items {
		records = append(records, IndexRecord{
			ID:             item.ID,
			Kind:           EntryKind(item.Type),
			SizeBytes:      item.Bytes,
			SharedWith:     append([]string(nil), item.SharedRefs...),
			UsedBy:         append([]string(nil), item.ActiveRefs...),
			OfflineFeature: item.OfflineFeature,
		})
	}
	previewID := legacy.PreviewID
	if previewID == "" {
		previewID = "imported-" + now.UTC().Format("20060102T150405")
	}
	preview := BuildPreview(records, previewID, now, true)
	if len(legacy.Checked) > 0 {
		preview = ApplySelection(preview, legacy.Checked)
	}
	return preview
}

// normalizeCurrent 对当前版本数据同样走统一规则重算，防止手工篡改或重放
// 旧界面数据后，展示状态与真实索引规则不一致。
func normalizeCurrent(preview Preview, now time.Time) Preview {
	records := make([]IndexRecord, 0, len(preview.Entries))
	for _, entry := range preview.Entries {
		record := IndexRecord{
			ID:             entry.ID,
			Kind:           entry.Kind,
			SizeBytes:      entry.SizeBytes,
			SharedWith:     append([]string(nil), entry.SharedWith...),
			UsedBy:         append([]string(nil), entry.UsedBy...),
			OfflineFeature: entry.OfflineFeature,
		}
		for _, copy := range entry.Copies {
			record.Copies = append(record.Copies, CopyRecord{
				ID: copy.ID, SizeBytes: copy.SizeBytes,
				UsedBy: append([]string(nil), copy.UsedBy...),
			})
		}
		records = append(records, record)
	}
	rebuilt := BuildPreview(records, preview.PreviewID, now, true)
	if len(preview.Selection) > 0 {
		rebuilt = ApplySelection(rebuilt, preview.Selection)
	}
	return rebuilt
}
