package pcvm

import "sync"

// VersionRegistry tracks the newest known data version per business and
// per page-scope cache key. Scope-level versions let a data change mark
// only the pages that actually changed instead of every cached page.
type VersionRegistry struct {
	mu         sync.RWMutex
	bizCurrent map[BizID]int64
	scope      map[string]int64
}

// NewVersionRegistry creates an empty registry.
func NewVersionRegistry() *VersionRegistry {
	return &VersionRegistry{
		bizCurrent: make(map[BizID]int64),
		scope:      make(map[string]int64),
	}
}

// SetBizVersion records the current dataset version for a business.
func (v *VersionRegistry) SetBizVersion(biz BizID, version int64) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.bizCurrent[biz] = version
}

// CurrentBizVersion returns the current dataset version for a business.
func (v *VersionRegistry) CurrentBizVersion(biz BizID) int64 {
	v.mu.RLock()
	defer v.mu.RUnlock()
	return v.bizCurrent[biz]
}

// SetScopeVersion records the newest known data version for one cache key.
func (v *VersionRegistry) SetScopeVersion(key string, version int64) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.scope[key] = version
}

// ScopeVersion returns the newest known version for a cache key, or 0.
func (v *VersionRegistry) ScopeVersion(key string) int64 {
	v.mu.RLock()
	defer v.mu.RUnlock()
	return v.scope[key]
}

// ResetBusiness drops all version state for a business (replay reset).
func (v *VersionRegistry) ResetBusiness(biz BizID, version int64) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.bizCurrent[biz] = version
	prefix := string(biz) + "|"
	for key := range v.scope {
		if len(key) >= len(prefix) && key[:len(prefix)] == prefix {
			delete(v.scope, key)
		}
	}
}
