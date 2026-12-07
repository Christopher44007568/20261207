// Package pcvm implements a pagination cache version manager: a local,
// versioned and expiring page cache with selective invalidation,
// cache-first back navigation, draft preservation, unconfirmed batch
// versions and checkpoint view masking.
package pcvm

import (
	"encoding/json"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	// DefaultPageSize is used when a request omits page_size.
	DefaultPageSize = 20
	// MaxPageSize bounds pagination to keep replay samples cheap.
	MaxPageSize = 100
	// DefaultTTL is the default cache lifetime for a page snapshot.
	DefaultTTL = 5 * time.Minute
)

// Cache visit states.
const (
	CacheStateFresh = "fresh"
	CacheStateStale = "stale"
)

// Batch lifecycle states.
const (
	BatchPending   = "pending"
	BatchConfirmed = "confirmed"
)

// Staleness / invalidation reasons reported to callers.
const (
	ReasonExpired        = "expired"
	ReasonVersionChanged = "data_version_changed"
	ReasonInvalidated    = "invalidated"
	ReasonFilterChanged  = "filter_changed"
	ReasonCheckpointPin  = "checkpoint_pinned_revision"
)

// BizID is the business identifier under which replay samples and cache
// scopes are organised, e.g. "order-page".
type BizID string

// Filter is an order-independent set of equality conditions. A nil/empty
// filter means the unfiltered list.
type Filter struct {
	Conditions map[string]string `json:"conditions,omitempty"`
}

// Key returns a canonical, deterministic representation of the filter.
// encoding/json sorts map keys, so the result is stable across builds.
func (f Filter) Key() string {
	if len(f.Conditions) == 0 {
		return ""
	}
	encoded, err := json.Marshal(f.Conditions)
	if err != nil {
		keys := make([]string, 0, len(f.Conditions))
		for key := range f.Conditions {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		parts := make([]string, 0, len(keys))
		for _, key := range keys {
			parts = append(parts, key+"="+f.Conditions[key])
		}
		return strings.Join(parts, "&")
	}
	return string(encoded)
}

// PageRequest identifies one page of one business list under one filter.
type PageRequest struct {
	BizID    BizID  `json:"bizId"`
	Filter   Filter `json:"filter"`
	Page     int    `json:"page"`
	PageSize int    `json:"pageSize"`
}

// Normalize fills defaults and clamps out-of-range pagination values.
func (r PageRequest) Normalize(defaultSize int) PageRequest {
	if r.Page < 1 {
		r.Page = 1
	}
	if r.PageSize <= 0 {
		r.PageSize = defaultSize
	}
	if r.PageSize > MaxPageSize {
		r.PageSize = MaxPageSize
	}
	return r
}

// CacheKey returns the storage key for this page request.
func (r PageRequest) CacheKey() string {
	return CacheKeyOf(r.BizID, r.Filter.Key(), r.Page, r.PageSize)
}

// CacheKeyOf builds the composite cache key from its components.
func CacheKeyOf(biz BizID, filterKey string, page, pageSize int) string {
	return string(biz) + "|" + filterKey + "|p" + strconv.Itoa(page) +
		"|s" + strconv.Itoa(pageSize)
}

// Record is one business item carried by a page. Fields are opaque to the
// cache; sample sources use them for filter matching.
type Record struct {
	ID     string         `json:"id"`
	Fields map[string]any `json:"fields,omitempty"`
}

// PageData is an immutable snapshot of one page at one data version.
type PageData struct {
	BizID       string   `json:"bizId"`
	FilterKey   string   `json:"filterKey"`
	Page        int      `json:"page"`
	PageSize    int      `json:"pageSize"`
	Total       int      `json:"total"`
	DataVersion int64    `json:"dataVersion"`
	Records     []Record `json:"records"`
}

// PageRef points at a page scope inside a business. Empty FilterKey means
// "any filter"; zero PageSize means "any page size".
type PageRef struct {
	FilterKey string `json:"filterKey,omitempty"`
	Page      int    `json:"page"`
	PageSize  int    `json:"pageSize,omitempty"`
}

// Selector narrows a cache operation to a business, one filter and/or a
// set of pages. Zero-value fields widen the scope.
type Selector struct {
	BizID     BizID     `json:"bizId"`
	FilterKey string    `json:"filterKey,omitempty"`
	Pages     []PageRef `json:"pages,omitempty"`
}

// Clock is injectable so expiry behaviour is deterministic in tests.
type Clock interface {
	Now() time.Time
}

// SystemClock returns wall-clock time.
type SystemClock struct{}

// Now implements Clock.
func (SystemClock) Now() time.Time { return time.Now() }

// FakeClock is a manually controlled clock for tests and replay scripts.
type FakeClock struct {
	now time.Time
}

// NewFakeClock creates a FakeClock fixed at t.
func NewFakeClock(t time.Time) *FakeClock { return &FakeClock{now: t} }

// Now implements Clock.
func (c *FakeClock) Now() time.Time { return c.now }

// Advance moves the clock forward by d.
func (c *FakeClock) Advance(d time.Duration) { c.now = c.now.Add(d) }

// Set moves the clock to t.
func (c *FakeClock) Set(t time.Time) { c.now = t }
