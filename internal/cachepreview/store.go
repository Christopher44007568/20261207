package cachepreview

import (
	"errors"
	"fmt"
	"sort"
	"sync"
)

// ErrUnknownPreview 表示预览会话不存在或已被清理。
var ErrUnknownPreview = errors.New("cachepreview: unknown preview id")

// ErrEntryNotFound 表示待清理对象已不在缓存索引中。
var ErrEntryNotFound = errors.New("cachepreview: entry not found")

// ErrEntryInUse 表示对象仍被离线功能引用。
var ErrEntryInUse = errors.New("cachepreview: entry still in use")

// ErrStale 表示预览页面已经离开，会话不再接受写入。
var ErrStale = errors.New("cachepreview: preview is stale and no longer accepts changes")

// DeleteHook 可注入删除失败，用于验证执行回滚。
type DeleteHook func(id string) error

// IndexRecord 是缓存索引中的一个逻辑对象。
type IndexRecord struct {
	ID             string
	Kind           EntryKind
	SizeBytes      int64
	Path           string
	SharedWith     []string
	UsedBy         []string
	Copies         []CopyRecord
	OfflineFeature string
	RebuildCost    RebuildCost
}

// CopyRecord 表示共享逻辑对象的一个物理副本。
type CopyRecord struct {
	ID        string
	Path      string
	SizeBytes int64
	UsedBy    []string
}

// Store 是确定性的内存缓存索引。生产环境可由文件系统索引适配器替换，
// 但清理事务始终通过 Snapshot/Restore 保证失败后索引回到执行前状态。
type Store struct {
	mu           sync.RWMutex
	records      map[string]IndexRecord
	deleteHook   DeleteHook
	deletedCount int
}

// NewStore 创建空缓存索引。
func NewStore() *Store {
	return &Store{records: make(map[string]IndexRecord)}
}

// SetDeleteHook 设置删除钩子。
func (s *Store) SetDeleteHook(hook DeleteHook) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.deleteHook = hook
}

// Upsert 写入或替换一条索引记录。
func (s *Store) Upsert(record IndexRecord) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.records[record.ID] = cloneRecord(record)
}

// ActiveRecords 返回按 ID 排序的索引快照，调用方可安全读取。
func (s *Store) ActiveRecords() []IndexRecord {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ids := make([]string, 0, len(s.records))
	for id := range s.records {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	result := make([]IndexRecord, 0, len(ids))
	for _, id := range ids {
		result = append(result, cloneRecord(s.records[id]))
	}
	return result
}

// Snapshot 深拷贝当前索引，供清理事务回滚。
func (s *Store) Snapshot() []IndexRecord {
	return s.ActiveRecords()
}

// Restore 用执行前快照完整恢复索引和删除计数。
func (s *Store) Restore(snapshot []IndexRecord) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.records = make(map[string]IndexRecord, len(snapshot))
	for _, record := range snapshot {
		s.records[record.ID] = cloneRecord(record)
	}
	s.deletedCount = 0
}

// Delete 删除一个逻辑对象；钩子失败时不修改索引。
func (s *Store) Delete(id string) error {
	s.mu.Lock()
	hook := s.deleteHook
	_, ok := s.records[id]
	s.mu.Unlock()
	if !ok {
		return fmt.Errorf("%w: %s", ErrEntryNotFound, id)
	}
	if hook != nil {
		if err := hook(id); err != nil {
			return err
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.records[id]; !ok {
		return fmt.Errorf("%w: %s", ErrEntryNotFound, id)
	}
	delete(s.records, id)
	s.deletedCount++
	return nil
}

// DeleteCopy 删除共享对象中一个无人使用的物理副本；若删除最后一个副本，
// 同时移除逻辑索引记录。
func (s *Store) DeleteCopy(parentID, copyID string) error {
	s.mu.Lock()
	hook := s.deleteHook
	record, ok := s.records[parentID]
	s.mu.Unlock()
	if !ok {
		return ErrEntryNotFound
	}
	if hook != nil {
		if err := hook(copyID); err != nil {
			return err
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	record, ok = s.records[parentID]
	if !ok {
		return ErrEntryNotFound
	}
	next := make([]CopyRecord, 0, len(record.Copies))
	found := false
	for _, copy := range record.Copies {
		if copy.ID == copyID {
			found = true
			continue
		}
		next = append(next, cloneCopy(copy))
	}
	if !found {
		return ErrEntryNotFound
	}
	record.Copies = next
	if len(record.Copies) == 0 {
		delete(s.records, parentID)
	} else {
		s.records[parentID] = record
	}
	s.deletedCount++
	return nil
}

// DeletedCount 返回当前事务后仍保留的删除计数；恢复后归零。
func (s *Store) DeletedCount() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.deletedCount
}

func cloneRecord(record IndexRecord) IndexRecord {
	record.SharedWith = append([]string(nil), record.SharedWith...)
	record.UsedBy = append([]string(nil), record.UsedBy...)
	record.Copies = cloneCopies(record.Copies)
	return record
}

func cloneCopies(copies []CopyRecord) []CopyRecord {
	if copies == nil {
		return nil
	}
	result := make([]CopyRecord, len(copies))
	for i, copy := range copies {
		result[i] = cloneCopy(copy)
	}
	return result
}

func cloneCopy(copy CopyRecord) CopyRecord {
	copy.UsedBy = append([]string(nil), copy.UsedBy...)
	return copy
}
