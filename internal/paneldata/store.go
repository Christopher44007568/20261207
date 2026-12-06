package paneldata

import (
	"fmt"
	"sync"
	"time"
)

// LayoutStore is a revisioned map keyed by Scope.ProfileKey. A write requires
// the revision the client last read; a mismatch returns both records.
type LayoutStore struct {
	mu      sync.RWMutex
	records map[string]LayoutRecord
	now     func() time.Time
}

func NewLayoutStore() *LayoutStore {
	return &LayoutStore{records: make(map[string]LayoutRecord), now: time.Now}
}

func (s *LayoutStore) Get(scope Scope, filter string) LayoutRecord {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if rec, ok := s.records[scope.ProfileKey()]; ok {
		rec.RequestID = ""
		rec.Layout = CloneLayout(rec.Layout)
		rec.Persisted = true
		return rec
	}
	return LayoutRecord{
		Scope: scope, ProfileKey: scope.ProfileKey(), Revision: 0,
		Layout: DefaultLayout(scope, filter), Persisted: false,
	}
}

func (s *LayoutStore) Save(scope Scope, expectedRevision int64, draft LayoutDocument) (LayoutRecord, error) {
	if err := scope.Validate(); err != nil {
		return LayoutRecord{}, err
	}
	clean, err := NormalizeLayout(scope, draft)
	if err != nil {
		return LayoutRecord{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	key := scope.ProfileKey()
	current, exists := s.records[key]
	currentRevision := int64(0)
	if exists {
		currentRevision = current.Revision
	} else {
		current = LayoutRecord{
			Scope: scope, ProfileKey: key, Revision: 0,
			Layout: DefaultLayout(scope, clean.Filter), Persisted: false,
		}
	}
	if expectedRevision != currentRevision {
		current.Persisted = exists
		current.Layout = CloneLayout(current.Layout)
		return LayoutRecord{}, &ConflictError{
			ProfileKey: key, Expected: expectedRevision,
			Current: current, Attempted: CloneLayout(clean),
		}
	}

	next := LayoutRecord{
		Scope: scope, ProfileKey: key, Revision: currentRevision + 1,
		Layout: CloneLayout(clean), UpdatedAt: s.now().UTC(), Persisted: true,
	}
	s.records[key] = next
	return next, nil
}

// SessionStore makes attempt generations explicit. Fail closes the current
// attempt; every late ingest must present the exact attempt id and is rejected
// once that attempt is no longer current.
type SessionStore struct {
	mu       sync.Mutex
	sessions map[string]*SessionRecord
	next     int64
	now      func() time.Time
}

type Attempt struct {
	ID     string `json:"attemptId"`
	Epoch  int64  `json:"epoch"`
	Status string `json:"status"`
}

type SessionRecord struct {
	RequestID  string    `json:"requestId,omitempty"`
	ID         string    `json:"sessionId"`
	Scope      Scope     `json:"scope"`
	Attempt    Attempt   `json:"attempt"`
	Status     string    `json:"status"`
	FailedStep string    `json:"failedStep,omitempty"`
	Accepted   []string  `json:"accepted"`
	Rejected   int       `json:"rejectedLate"`
	UpdatedAt  time.Time `json:"updatedAt"`
}

type OpenSessionInput struct {
	Scope  Scope  `json:"scope"`
	Filter string `json:"filter"`
}

func NewSessionStore() *SessionStore {
	return &SessionStore{
		sessions: make(map[string]*SessionRecord),
		now:      time.Now,
	}
}

func (s *SessionStore) Open(input OpenSessionInput) (SessionRecord, error) {
	if err := input.Scope.Validate(); err != nil {
		return SessionRecord{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.next++
	id := fmt.Sprintf("session-%d", s.next)
	rec := &SessionRecord{
		ID: id, Scope: input.Scope, Status: "open",
		Attempt:  Attempt{ID: id + "/attempt-1", Epoch: 1, Status: "open"},
		Accepted: []string{}, UpdatedAt: s.now().UTC(),
	}
	s.sessions[id] = rec
	return cloneSession(*rec), nil
}

func (s *SessionStore) Get(id string) (SessionRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.sessions[id]
	if !ok {
		return SessionRecord{}, ErrSessionMissing
	}
	return cloneSession(*rec), nil
}

func (s *SessionStore) Fail(id, attemptID, step string) (SessionRecord, error) {
	if step == "" {
		return SessionRecord{}, fmt.Errorf("paneldata: failing step is required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.sessions[id]
	if !ok {
		return SessionRecord{}, ErrSessionMissing
	}
	if rec.Attempt.ID != attemptID || rec.Attempt.Status != "open" || rec.Status != "open" {
		return SessionRecord{}, ErrStaleAttempt
	}
	rec.Attempt.Status = "failed"
	rec.Status = "failed"
	rec.FailedStep = step
	rec.UpdatedAt = s.now().UTC()
	return cloneSession(*rec), nil
}

// Reopen allocates a fresh attempt after a failed step. Accepted rows from the
// old attempt stay in history but never become part of the new attempt.
func (s *SessionStore) Reopen(id string) (SessionRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.sessions[id]
	if !ok {
		return SessionRecord{}, ErrSessionMissing
	}
	if rec.Status == "open" && rec.Attempt.Status == "open" {
		return cloneSession(*rec), nil
	}
	rec.Attempt = Attempt{
		ID:    fmt.Sprintf("%s/attempt-%d", id, rec.Attempt.Epoch+1),
		Epoch: rec.Attempt.Epoch + 1, Status: "open",
	}
	rec.Status = "open"
	rec.FailedStep = ""
	rec.Accepted = []string{}
	rec.UpdatedAt = s.now().UTC()
	return cloneSession(*rec), nil
}

type IngestInput struct {
	AttemptID string `json:"attemptId"`
	DataID    string `json:"dataId"`
	Value     string `json:"value"`
}

type IngestResult struct {
	Accepted bool          `json:"accepted"`
	Reason   string        `json:"reason"`
	Session  SessionRecord `json:"session"`
}

func (s *SessionStore) Ingest(id string, input IngestInput) (IngestResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.sessions[id]
	if !ok {
		return IngestResult{}, ErrSessionMissing
	}
	if rec.Status != "open" || rec.Attempt.Status != "open" || rec.Attempt.ID != input.AttemptID {
		rec.Rejected++
		rec.UpdatedAt = s.now().UTC()
		return IngestResult{
			Accepted: false, Reason: "stale-attempt", Session: cloneSession(*rec),
		}, nil
	}
	if input.DataID == "" {
		return IngestResult{}, fmt.Errorf("paneldata: dataId is required")
	}
	rec.Accepted = append(rec.Accepted, input.DataID)
	rec.UpdatedAt = s.now().UTC()
	return IngestResult{Accepted: true, Reason: "current-attempt", Session: cloneSession(*rec)}, nil
}

func cloneSession(in SessionRecord) SessionRecord {
	out := in
	out.Accepted = append([]string{}, in.Accepted...)
	return out
}
