package offline

import (
	"sort"
	"sync"
	"time"
)

// Draft is a user-editable document. Origin records where the latest
// version was created: "server" (old cache) or "offline" (new draft
// created while offline).
type Draft struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Body      string `json:"body"`
	UpdatedAt int64  `json:"updatedAt"`
	Origin    string `json:"origin"`
}

// RestoreRequest is sent by the client when leaving offline mode.
type RestoreRequest struct {
	// OfflineDrafts are drafts created or edited during offline mode.
	OfflineDrafts []Draft `json:"offlineDrafts"`
	// KnownRevs maps draft ID to the UpdatedAt the client already holds,
	// so the server only returns the necessary delta.
	KnownRevs map[string]int64 `json:"knownRevs"`
}

// RestoreResponse carries only the data the client still needs.
type RestoreResponse struct {
	// Merged contains offline drafts accepted by the server.
	Merged []Draft `json:"merged"`
	// Delta contains server drafts newer than the client's known revisions.
	Delta []Draft `json:"delta"`
}

// Store keeps the server-side draft cache plus a read-only history log.
type Store struct {
	mu      sync.Mutex
	drafts  map[string]Draft
	history []Draft
}

func NewStore() *Store {
	return &Store{drafts: map[string]Draft{}}
}

// Seed replaces the server cache, simulating pre-existing old data.
func (s *Store) Seed(drafts []Draft) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.drafts = map[string]Draft{}
	for _, d := range drafts {
		s.drafts[d.ID] = d
	}
}

// Drafts returns the current server cache sorted by ID.
func (s *Store) Drafts() []Draft {
	s.mu.Lock()
	defer s.mu.Unlock()
	return sortedDrafts(s.drafts)
}

// Restore merges offline drafts into the server cache and returns only the
// necessary delta for the client. A draft created offline always wins over
// the old cached version of the same ID; offline data is never overwritten
// by stale cache.
func (s *Store) Restore(req RestoreRequest) RestoreResponse {
	s.mu.Lock()
	defer s.mu.Unlock()

	resp := RestoreResponse{}
	for _, d := range req.OfflineDrafts {
		if d.Origin == "" {
			d.Origin = "offline"
		}
		if d.UpdatedAt == 0 {
			d.UpdatedAt = time.Now().Unix()
		}
		cached, ok := s.drafts[d.ID]
		if !ok || d.UpdatedAt >= cached.UpdatedAt {
			s.drafts[d.ID] = d
			resp.Merged = append(resp.Merged, d)
		}
	}
	for id, d := range s.drafts {
		known, seen := req.KnownRevs[id]
		if !seen || d.UpdatedAt > known {
			resp.Delta = append(resp.Delta, d)
		}
	}
	sort.Slice(resp.Merged, func(i, j int) bool { return resp.Merged[i].ID < resp.Merged[j].ID })
	sort.Slice(resp.Delta, func(i, j int) bool { return resp.Delta[i].ID < resp.Delta[j].ID })
	return resp
}

func sortedDrafts(m map[string]Draft) []Draft {
	out := make([]Draft, 0, len(m))
	for _, d := range m {
		out = append(out, d)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}
