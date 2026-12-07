package main

import (
	"fmt"
	"sort"
	"sync"
	"time"
)

type task struct {
	ID         string    `json:"id"`
	Version    int       `json:"version"`
	Attempt    int       `json:"attempt"`
	Status     string    `json:"status"`
	Draft      string    `json:"draft"`
	CreatedAt  time.Time `json:"createdAt"`
	ReplacesID string    `json:"replacesId,omitempty"`
}

type historyEntry struct {
	ID       string    `json:"id"`
	Version  int       `json:"version"`
	Event    string    `json:"event"`
	Detail   string    `json:"detail"`
	At       time.Time `json:"at"`
	ReadOnly bool      `json:"readOnly"`
}

type pairObject struct {
	ID             string         `json:"id"`
	Name           string         `json:"name"`
	Counterparty   string         `json:"counterparty"`
	Version        int            `json:"version"`
	CurrentTask    *task          `json:"currentTask"`
	Draft          string         `json:"draft"`
	DraftUpdatedAt time.Time      `json:"draftUpdatedAt"`
	History        []historyEntry `json:"history"`
}

type pairStore struct {
	mu      sync.RWMutex
	objects map[string]*pairObject
	order   []string
	seq     int
}

func newPairStore() *pairStore {
	now := time.Now().UTC()
	store := &pairStore{objects: make(map[string]*pairObject)}
	seed := []*pairObject{
		{
			ID:           "pair-a",
			Name:         "华东仓 · 采购单",
			Counterparty: "供应商青岚",
			Version:      2,
			CurrentTask: &task{
				ID:        "task-a-v2-1",
				Version:   2,
				Attempt:   1,
				Status:    "running",
				CreatedAt: now.Add(-8 * time.Minute),
			},
			Draft:          "供应商青岚：首批交付 120 件，复核批次号后提交。",
			DraftUpdatedAt: now.Add(-10 * time.Minute),
			History: []historyEntry{{
				ID:       "hist-a-v2",
				Version:  2,
				Event:    "版本建立",
				Detail:   "当前基线版本 v2，历史记录仅供只读查看。",
				At:       now.Add(-12 * time.Minute),
				ReadOnly: true,
			}},
		},
		{
			ID:             "pair-b",
			Name:           "华南仓 · 采购单",
			Counterparty:   "供应商远帆",
			Version:        3,
			CurrentTask:    nil,
			Draft:          "供应商远帆：请按新税率重新核算。",
			DraftUpdatedAt: now.Add(-20 * time.Minute),
			History: []historyEntry{{
				ID:       "hist-b-v3",
				Version:  3,
				Event:    "税率变更",
				Detail:   "v3 已由财务并发更新，旧任务不可改写历史。",
				At:       now.Add(-22 * time.Minute),
				ReadOnly: true,
			}},
		},
		{
			ID:             "pair-c",
			Name:           "西南仓 · 调拨单",
			Counterparty:   "承运商星桥",
			Version:        1,
			CurrentTask:    nil,
			Draft:          "承运商星桥：等待确认冷链车辆信息。",
			DraftUpdatedAt: now.Add(-30 * time.Minute),
			History: []historyEntry{{
				ID:       "hist-c-v1",
				Version:  1,
				Event:    "版本建立",
				Detail:   "初始版本，可直接创建配对任务。",
				At:       now.Add(-30 * time.Minute),
				ReadOnly: true,
			}},
		},
	}
	for _, object := range seed {
		store.objects[object.ID] = object
		store.order = append(store.order, object.ID)
	}
	return store
}

func (s *pairStore) list() []pairObject {
	s.mu.RLock()
	defer s.mu.RUnlock()
	result := make([]pairObject, 0, len(s.order))
	for _, id := range s.order {
		result = append(result, *cloneObject(s.objects[id]))
	}
	return result
}

func (s *pairStore) get(id string) (pairObject, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	object, ok := s.objects[id]
	if !ok {
		return pairObject{}, false
	}
	return *cloneObject(object), true
}

func (s *pairStore) nextID(prefix string) string {
	s.seq++
	return fmt.Sprintf("%s-%d-%d", prefix, time.Now().UnixMilli(), s.seq)
}

func (s *pairStore) saveDraft(id, draft string) (pairObject, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	object, ok := s.objects[id]
	if !ok {
		return pairObject{}, errNotFound
	}
	object.Draft = draft
	object.DraftUpdatedAt = time.Now().UTC()
	return *cloneObject(object), nil
}

func (s *pairStore) run(id, draft string) (pairObject, task, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	object, ok := s.objects[id]
	if !ok {
		return pairObject{}, task{}, errNotFound
	}
	if draft != "" {
		object.Draft = draft
		object.DraftUpdatedAt = time.Now().UTC()
	}
	attempt := 1
	if object.CurrentTask != nil {
		attempt = object.CurrentTask.Attempt + 1
	}
	created := task{
		ID:        s.nextID("task"),
		Version:   object.Version,
		Attempt:   attempt,
		Status:    "running",
		Draft:     object.Draft,
		CreatedAt: time.Now().UTC(),
	}
	object.CurrentTask = &created
	object.History = appendHistory(object.History, historyEntry{
		ID:       s.nextID("hist"),
		Version:  object.Version,
		Event:    "创建配对任务",
		Detail:   fmt.Sprintf("任务 %s 已绑定当前版本 v%d。", created.ID, created.Version),
		At:       time.Now().UTC(),
		ReadOnly: true,
	})
	return *cloneObject(object), created, nil
}

func (s *pairStore) retry(id, oldTaskID string, expectedVersion int, draft *string) (pairObject, task, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	object, ok := s.objects[id]
	if !ok {
		return pairObject{}, task{}, errNotFound
	}
	if draft != nil {
		object.Draft = *draft
		object.DraftUpdatedAt = time.Now().UTC()
	}

	attempt := 1
	if object.CurrentTask != nil {
		attempt = object.CurrentTask.Attempt + 1
	}
	created := task{
		ID:         s.nextID("task"),
		Version:    object.Version,
		Attempt:    attempt,
		Status:     "queued",
		Draft:      object.Draft,
		CreatedAt:  time.Now().UTC(),
		ReplacesID: oldTaskID,
	}
	object.CurrentTask = &created
	object.History = appendHistory(object.History, historyEntry{
		ID:       s.nextID("hist"),
		Version:  object.Version,
		Event:    "版本化重试",
		Detail:   retryDetail(oldTaskID, expectedVersion, created),
		At:       time.Now().UTC(),
		ReadOnly: true,
	})
	return *cloneObject(object), created, nil
}

func retryDetail(oldTaskID string, expectedVersion int, created task) string {
	if expectedVersion > 0 && expectedVersion != created.Version {
		return fmt.Sprintf("旧任务 %s 属于 v%d，已改为绑定当前版本 v%d 的新任务 %s。",
			oldTaskID, expectedVersion, created.Version, created.ID)
	}
	return fmt.Sprintf("重试已创建新任务 %s，并绑定当前版本 v%d；旧任务不迁移。",
		created.ID, created.Version)
}

func (s *pairStore) concurrentChange(id, summary string) (pairObject, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	object, ok := s.objects[id]
	if !ok {
		return pairObject{}, errNotFound
	}
	if summary == "" {
		summary = "检测到其他会话提交了新版本"
	}
	from := object.Version
	object.Version++
	object.History = appendHistory(object.History, historyEntry{
		ID:       s.nextID("hist"),
		Version:  object.Version,
		Event:    "并发版本更新",
		Detail:   fmt.Sprintf("%s：v%d → v%d。历史只读；当前任务保持继续执行。", summary, from, object.Version),
		At:       time.Now().UTC(),
		ReadOnly: true,
	})
	return *cloneObject(object), nil
}

func appendHistory(entries []historyEntry, entry historyEntry) []historyEntry {
	entries = append(entries, entry)
	sort.SliceStable(entries, func(i, j int) bool {
		return entries[i].At.Before(entries[j].At)
	})
	return entries
}

func cloneObject(object *pairObject) *pairObject {
	if object == nil {
		return nil
	}
	copy := *object
	if object.CurrentTask != nil {
		taskCopy := *object.CurrentTask
		copy.CurrentTask = &taskCopy
	}
	copy.History = append([]historyEntry(nil), object.History...)
	return &copy
}
