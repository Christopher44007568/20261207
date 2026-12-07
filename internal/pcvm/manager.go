package pcvm

import (
	"context"
	"time"
)

// Options configures a Manager.
type Options struct {
	TTL             time.Duration
	Clock           Clock
	DefaultPageSize int
}

// VisitOptions controls a cache-first page visit.
type VisitOptions struct {
	CheckpointID string
}

// CacheVisit describes how a page was served and whether a newer version may
// exist.
type CacheVisit struct {
	Hit               bool      `json:"hit"`
	ServedFrom        string    `json:"servedFrom"` // origin | cache | history
	State             string    `json:"state"`      // fresh | stale
	Revision          int64     `json:"revision"`
	CachedDataVersion int64     `json:"cachedDataVersion"`
	ScopeDataVersion  int64     `json:"scopeDataVersion"`
	CachedAt          time.Time `json:"cachedAt"`
	ExpiresAt         time.Time `json:"expiresAt"`
	Expired           bool      `json:"expired"`
	Stale             bool      `json:"stale"`
	UpdateAvailable   bool      `json:"updateAvailable"`
	MaybeUpdate       bool      `json:"maybeUpdate"`
	Reasons           []string  `json:"reasons"`
	RevalidateError   string    `json:"revalidateError,omitempty"`
}

// VisitResult is the response of a cache-first page visit.
type VisitResult struct {
	Request    PageRequest `json:"request"`
	Cache      *CacheVisit `json:"cache"`
	Page       *PageData   `json:"page"`
	Checkpoint *Checkpoint `json:"checkpoint,omitempty"`
	View       *ViewResult `json:"view,omitempty"`
}

// AdvanceRequest drives a data-version change with selective page scope.
type AdvanceRequest struct {
	BizID     BizID     `json:"bizId"`
	Version   int64     `json:"version"` // 0 => current + 1
	Note      string    `json:"note,omitempty"`
	All       bool      `json:"all"`
	FilterKey string    `json:"filterKey,omitempty"`
	Affected  []PageRef `json:"affected,omitempty"`
}

// AdvanceResult reports which cached page scopes were invalidated.
type AdvanceResult struct {
	BizID       string   `json:"bizId"`
	Version     int64    `json:"version"`
	MarkedPages int      `json:"markedPages"`
	MarkedKeys  []string `json:"markedKeys"`
	Reason      string   `json:"reason"`
	Note        string   `json:"note,omitempty"`
}

// InvalidateRequest is a selective cache invalidation command.
type InvalidateRequest struct {
	Selector Selector `json:"selector"`
	Reason   string   `json:"reason,omitempty"`
	Hard     bool     `json:"hard,omitempty"`
}

// InvalidateResult reports the effect of an invalidation command.
type InvalidateResult struct {
	Mode          string   `json:"mode"` // stale-mark | hard-delete
	MarkedEntries int      `json:"markedEntries,omitempty"`
	RemovedSlots  int      `json:"removedSlots,omitempty"`
	Keys          []string `json:"keys,omitempty"`
}

// ClearResult reports a cache clear and proves drafts were preserved.
type ClearResult struct {
	RemovedSlots    int `json:"removedSlots"`
	DraftsPreserved int `json:"draftsPreserved"`
}

// Manager orchestrates the cache, version registry, drafts, batches and
// checkpoints for one or more business identifiers.
type Manager struct {
	source      Source
	clock       Clock
	ttl         time.Duration
	defaultSize int

	cache       *PageCache
	versions    *VersionRegistry
	drafts      *DraftStore
	batches     *BatchManager
	checkpoints *CheckpointStore
}

// NewManager wires the domain components. A *SampleSource seeds business
// current versions and preset checkpoints.
func NewManager(source Source, opts Options) *Manager {
	clock := opts.Clock
	if clock == nil {
		clock = SystemClock{}
	}
	ttl := opts.TTL
	if ttl <= 0 {
		ttl = DefaultTTL
	}
	defaultSize := opts.DefaultPageSize
	if defaultSize <= 0 {
		defaultSize = DefaultPageSize
	}
	m := &Manager{
		source:      source,
		clock:       clock,
		ttl:         ttl,
		defaultSize: defaultSize,
		cache:       NewPageCache(clock),
		versions:    NewVersionRegistry(),
		drafts:      NewDraftStore(clock),
		batches:     NewBatchManager(clock),
		checkpoints: NewCheckpointStore(clock),
	}
	if seeder, ok := source.(interface{ AllSamples() []*Sample }); ok {
		for _, sample := range seeder.AllSamples() {
			m.versions.SetBizVersion(BizID(sample.BizID), sample.CurrentVersion)
			for _, cp := range sample.Checkpoints {
				m.checkpoints.Seed(&Checkpoint{
					ID:          cp.ID,
					BizID:       BizID(sample.BizID),
					Name:        cp.Name,
					Note:        cp.Note,
					Conditions:  cp.Conditions,
					DataVersion: cp.DataVersion,
				})
			}
		}
	}
	return m
}

// Cache exposes the page cache.
func (m *Manager) Cache() *PageCache { return m.cache }

// Drafts exposes the draft store.
func (m *Manager) Drafts() *DraftStore { return m.drafts }

// Batches exposes the batch manager.
func (m *Manager) Batches() *BatchManager { return m.batches }

// Checkpoints exposes the checkpoint store.
func (m *Manager) Checkpoints() *CheckpointStore { return m.checkpoints }

// Versions exposes the version registry.
func (m *Manager) Versions() *VersionRegistry { return m.versions }

// Source exposes the backing sample source.
func (m *Manager) Source() Source { return m.source }

func (m *Manager) normalize(req PageRequest) PageRequest {
	size := m.defaultSize
	if ss, ok := m.source.(*SampleSource); ok {
		if sample, err := ss.Sample(req.BizID); err == nil && sample.DefaultPageSize > 0 {
			size = sample.DefaultPageSize
		}
	}
	return req.Normalize(size)
}

// Visit returns a page cache-first. If a cached snapshot exists it is
// returned immediately together with staleness / new-version hints; the
// origin is only consulted on a cache miss.
func (m *Manager) Visit(ctx context.Context, req PageRequest, opts VisitOptions) (*VisitResult, error) {
	req = m.normalize(req)
	cp, err := m.checkpoints.Resolve(opts.CheckpointID, req.BizID)
	if err != nil {
		return nil, err
	}
	key := req.CacheKey()

	var entry *Entry
	var servedFrom string
	if cp != nil && cp.DataVersion > 0 {
		if pinned := m.cache.RevisionAt(key, cp.DataVersion); pinned != nil {
			entry = pinned
			servedFrom = "history"
		}
	}
	if entry == nil {
		entry = m.cache.Get(key)
		if entry != nil {
			servedFrom = "cache"
		}
	}
	if entry == nil {
		data, err := m.source.Fetch(ctx, FetchRequest{
			BizID:       req.BizID,
			Filter:      req.Filter,
			Page:        req.Page,
			PageSize:    req.PageSize,
			DataVersion: m.versions.CurrentBizVersion(req.BizID),
		})
		if err != nil {
			return nil, err
		}
		entry = m.cache.Put(*data, m.ttl)
		m.versions.SetScopeVersion(key, data.DataVersion)
		servedFrom = "origin"
	}
	return m.assemble(req, entry, servedFrom, cp), nil
}

// Revalidate fetches the current data version and stores it as a NEW cache
// revision. The previous revision stays intact; the new page never mixes
// records from the old snapshot.
func (m *Manager) Revalidate(ctx context.Context, req PageRequest, opts VisitOptions) (*VisitResult, error) {
	req = m.normalize(req)
	cp, err := m.checkpoints.Resolve(opts.CheckpointID, req.BizID)
	if err != nil {
		return nil, err
	}
	key := req.CacheKey()
	data, err := m.source.Fetch(ctx, FetchRequest{
		BizID:       req.BizID,
		Filter:      req.Filter,
		Page:        req.Page,
		PageSize:    req.PageSize,
		DataVersion: m.versions.CurrentBizVersion(req.BizID),
	})
	if err != nil {
		if fallback := m.cache.Get(key); fallback != nil {
			result := m.assemble(req, fallback, "cache", cp)
			result.Cache.RevalidateError = err.Error()
			return result, nil
		}
		return nil, err
	}
	entry := m.cache.Put(*data, m.ttl)
	m.versions.SetScopeVersion(key, data.DataVersion)
	return m.assemble(req, entry, "origin", cp), nil
}

// AdvanceVersion moves a business to a new data version and invalidates only
// the matched page scopes. Unmatched cached pages keep their fresh
// snapshot and receive no update hint.
func (m *Manager) AdvanceVersion(_ context.Context, req AdvanceRequest) (*AdvanceResult, error) {
	if req.BizID == "" {
		return nil, ErrMissingBizID
	}
	current := m.versions.CurrentBizVersion(req.BizID)
	version := req.Version
	if version <= 0 {
		version = current + 1
	}
	selector := Selector{BizID: req.BizID, FilterKey: req.FilterKey}
	if !req.All && len(req.Affected) > 0 {
		selector.Pages = req.Affected
	}
	keys := m.cache.MarkStaleKeys(selector, ReasonVersionChanged)
	for _, key := range keys {
		m.versions.SetScopeVersion(key, version)
	}
	m.versions.SetBizVersion(req.BizID, version)
	return &AdvanceResult{
		BizID:       string(req.BizID),
		Version:     version,
		MarkedPages: len(keys),
		MarkedKeys:  keys,
		Reason:      ReasonVersionChanged,
		Note:        req.Note,
	}, nil
}

// Invalidate applies a selective cache invalidation. The default mode marks
// entries stale (still servable with hints); Hard removes slots outright.
func (m *Manager) Invalidate(req InvalidateRequest) (*InvalidateResult, error) {
	if req.Selector.BizID == "" {
		return nil, ErrMissingBizID
	}
	reason := req.Reason
	if reason == "" {
		reason = ReasonInvalidated
	}
	if req.Hard {
		removed := m.cache.Delete(req.Selector)
		return &InvalidateResult{Mode: "hard-delete", RemovedSlots: removed}, nil
	}
	keys := m.cache.MarkStaleKeys(req.Selector, reason)
	return &InvalidateResult{Mode: "stale-mark", MarkedEntries: len(keys), Keys: keys}, nil
}

// ClearCache removes page cache slots for one business (or all when biz is
// empty). Drafts are separate and always preserved.
func (m *Manager) ClearCache(biz BizID) ClearResult {
	removed := m.cache.Delete(Selector{BizID: biz})
	return ClearResult{RemovedSlots: removed, DraftsPreserved: m.drafts.Count(biz)}
}

// ResetScenario restores a business to a replay checkpoint: its cache and
// version scope state are reset and the active checkpoint view is cleared.
func (m *Manager) ResetScenario(biz BizID, version int64) ClearResult {
	removed := m.cache.Delete(Selector{BizID: biz})
	m.versions.ResetBusiness(biz, version)
	m.checkpoints.ClearActive(biz)
	return ClearResult{RemovedSlots: removed, DraftsPreserved: m.drafts.Count(biz)}
}

func (m *Manager) assemble(req PageRequest, entry *Entry, servedFrom string, cp *Checkpoint) *VisitResult {
	visit := m.buildVisit(req.CacheKey(), entry, servedFrom)
	page := entry.Payload
	result := &VisitResult{Request: req, Cache: visit, Page: &page}
	if cp != nil {
		result.Checkpoint = cloneCheckpoint(cp)
		result.View = ApplyCheckpoint(cp, &page)
		result.Page = &page
	}
	return result
}

func (m *Manager) buildVisit(key string, entry *Entry, servedFrom string) *CacheVisit {
	now := m.clock.Now()
	scopeVersion := m.versions.ScopeVersion(key)
	if scopeVersion == 0 {
		scopeVersion = entry.DataVersion
	}
	expired := !now.Before(entry.ExpiresAt)
	versionNewer := scopeVersion > entry.DataVersion
	updateAvailable := versionNewer || entry.Stale
	maybeUpdate := expired && !updateAvailable
	fresh := !expired && !entry.Stale && !versionNewer
	state := CacheStateFresh
	if !fresh {
		state = CacheStateStale
	}
	reasons := make([]string, 0, 3)
	addReason := func(reason string) {
		for _, existing := range reasons {
			if existing == reason {
				return
			}
		}
		reasons = append(reasons, reason)
	}
	if entry.Stale {
		if entry.StaleReason != "" {
			addReason(entry.StaleReason)
		} else {
			addReason(ReasonInvalidated)
		}
	}
	if versionNewer {
		addReason(ReasonVersionChanged)
	}
	if expired {
		addReason(ReasonExpired)
	}
	return &CacheVisit{
		Hit:               servedFrom != "origin",
		ServedFrom:        servedFrom,
		State:             state,
		Revision:          entry.Revision,
		CachedDataVersion: entry.DataVersion,
		ScopeDataVersion:  scopeVersion,
		CachedAt:          entry.CachedAt,
		ExpiresAt:         entry.ExpiresAt,
		Expired:           expired,
		Stale:             entry.Stale,
		UpdateAvailable:   updateAvailable,
		MaybeUpdate:       maybeUpdate,
		Reasons:           reasons,
	}
}

// ErrMissingBizID is returned when a command lacks a business identifier.
var ErrMissingBizID = &pcvmError{msg: "bizId is required"}
