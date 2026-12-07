package pcvm

import (
	"sort"
	"sync"
	"time"
)

// Draft is a user-edited, unsaved page draft. Drafts are stored separately
// from the page cache so clearing the cache never removes the current
// page's work-in-progress.
type Draft struct {
	Key       string    `json:"key"`
	BizID     string    `json:"bizId"`
	FilterKey string    `json:"filterKey"`
	Page      int       `json:"page"`
	Content   string    `json:"content"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// DraftRequest is the upsert payload for a draft.
type DraftRequest struct {
	BizID   BizID  `json:"bizId"`
	Filter  Filter `json:"filter"`
	Page    int    `json:"page"`
	Content string `json:"content"`
}

// Key returns the stable draft key for a request.
func (d DraftRequest) Key() string {
	return CacheKeyOf(d.BizID, d.Filter.Key(), d.Page, 0)
}

// DraftStore is a goroutine-safe in-memory draft store.
type DraftStore struct {
	mu     sync.RWMutex
	drafts map[string]*Draft
	clock  Clock
}

// NewDraftStore creates an empty draft store.
func NewDraftStore(clock Clock) *DraftStore {
	if clock == nil {
		clock = SystemClock{}
	}
	return &DraftStore{drafts: make(map[string]*Draft), clock: clock}
}

// Save inserts or replaces a draft and returns the stored copy.
func (s *DraftStore) Save(req DraftRequest) *Draft {
	key := req.Key()
	now := s.clock.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	draft := &Draft{
		Key:       key,
		BizID:     string(req.BizID),
		FilterKey: req.Filter.Key(),
		Page:      req.Page,
		Content:   req.Content,
		UpdatedAt: now,
	}
	s.drafts[key] = draft
	return cloneDraft(draft)
}

// Get returns a draft by key, or nil.
func (s *DraftStore) Get(key string) *Draft {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneDraft(s.drafts[key])
}

// GetRequest returns a draft for a page request.
func (s *DraftStore) GetRequest(req DraftRequest) *Draft {
	return s.Get(req.Key())
}

// Delete removes a draft and reports whether it existed.
func (s *DraftStore) Delete(key string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.drafts[key]; !ok {
		return false
	}
	delete(s.drafts, key)
	return true
}

// Count returns the number of stored drafts, optionally scoped to a biz.
func (s *DraftStore) Count(biz BizID) int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if biz == "" {
		return len(s.drafts)
	}
	n := 0
	for _, draft := range s.drafts {
		if draft.BizID == string(biz) {
			n++
		}
	}
	return n
}

// List returns all drafts sorted by key.
func (s *DraftStore) List() []*Draft {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]*Draft, 0, len(s.drafts))
	for _, draft := range s.drafts {
		out = append(out, cloneDraft(draft))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out
}

func cloneDraft(in *Draft) *Draft {
	if in == nil {
		return nil
	}
	out := *in
	return &out
}
