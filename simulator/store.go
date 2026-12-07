package main

import (
	"sort"
	"sync"
	"time"
)

// FieldValue 是偏好设置的字段级记录：值 + 最后修改时间 + 来源。
// SourceKnown 为 false 表示来源不明确，此类修改在合并时不允许静默胜出。
type FieldValue struct {
	Value       any    `json:"value"`
	UpdatedAt   int64  `json:"updatedAt"` // Unix 毫秒
	Source      string `json:"source"`    // 标签页 ID 或 "server"
	SourceKnown bool   `json:"sourceKnown"`
}

// HistoryEntry 记录一次字段级变更，冲突完成后历史转为只读。
type HistoryEntry struct {
	Seq       int    `json:"seq"`
	Field     string `json:"field"`
	Value     any    `json:"value"`
	UpdatedAt int64  `json:"updatedAt"`
	Source    string `json:"source"`
	Version   int    `json:"version"`
	Note      string `json:"note,omitempty"`
}

// Store 是模拟器的内存偏好存储，带版本号与只读历史。
type Store struct {
	mu              sync.RWMutex
	version         int
	fields          map[string]FieldValue
	history         []HistoryEntry
	historyReadOnly bool
}

func NewStore() *Store {
	now := time.Now().UnixMilli()
	return &Store{
		version: 1,
		fields: map[string]FieldValue{
			"theme":         {Value: "light", UpdatedAt: now, Source: "server", SourceKnown: true},
			"language":      {Value: "zh-CN", UpdatedAt: now, Source: "server", SourceKnown: true},
			"fontSize":      {Value: float64(14), UpdatedAt: now, Source: "server", SourceKnown: true},
			"notifications": {Value: true, UpdatedAt: now, Source: "server", SourceKnown: true},
			"autoSave":      {Value: false, UpdatedAt: now, Source: "server", SourceKnown: true},
		},
	}
}

// Snapshot 返回当前版本与全部字段的拷贝。
func (s *Store) Snapshot() (int, map[string]FieldValue, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make(map[string]FieldValue, len(s.fields))
	for k, v := range s.fields {
		out[k] = v
	}
	return s.version, out, s.historyReadOnly
}

// ApplyField 写入单个字段并 bump 版本；历史只读后仍允许现有操作继续，
// 但不再追加历史条目（历史已封存为只读快照）。
func (s *Store) ApplyField(field string, fv FieldValue, note string) (int, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.version++
	s.fields[field] = fv
	if !s.historyReadOnly {
		s.history = append(s.history, HistoryEntry{
			Seq:       len(s.history) + 1,
			Field:     field,
			Value:     fv.Value,
			UpdatedAt: fv.UpdatedAt,
			Source:    fv.Source,
			Version:   s.version,
			Note:      note,
		})
	}
	return s.version, s.historyReadOnly
}

// SealHistory 在冲突协调完成后将历史转为只读。
func (s *Store) SealHistory() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.historyReadOnly = true
}

// History 返回历史拷贝。
func (s *Store) History() []HistoryEntry {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]HistoryEntry, len(s.history))
	copy(out, s.history)
	sort.Slice(out, func(i, j int) bool { return out[i].Seq < out[j].Seq })
	return out
}
