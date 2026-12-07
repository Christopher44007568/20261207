package mockbackend

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"sync"
	"time"

	"offlinequeue/internal/backend"
	"offlinequeue/internal/domain"
)

// Record is the mock server's versioned business record.
type Record struct {
	ID        string         `json:"id"`
	Version   int64          `json:"version"`
	Deleted   bool           `json:"deleted"`
	Data      map[string]any `json:"data,omitempty"`
	UpdatedAt time.Time      `json:"updatedAt"`
}

// Server is an in-process and HTTP-addressable mock change backend.
type Server struct {
	mu           sync.Mutex
	records      map[string]*Record
	ledger       map[string]*domain.Receipt
	attempts     map[string]int
	timeoutOnce  map[string]time.Duration
	defaultDelay time.Duration
	now          func() time.Time
}

func New() *Server {
	return &Server{
		records:      make(map[string]*Record),
		ledger:       make(map[string]*domain.Receipt),
		attempts:     make(map[string]int),
		timeoutOnce:  make(map[string]time.Duration),
		defaultDelay: 25 * time.Millisecond,
		now:          time.Now,
	}
}

func (s *Server) SetClock(now func() time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.now = now
}

// SeedRecord inserts a current versioned record for version-comparison demos.
func (s *Server) SeedRecord(rec Record) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if rec.Data == nil {
		rec.Data = make(map[string]any)
	}
	if rec.UpdatedAt.IsZero() {
		rec.UpdatedAt = s.now()
	}
	cp := rec
	cp.Data = cloneMap(rec.Data)
	s.records[rec.ID] = &cp
}

func (s *Server) Reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.records = make(map[string]*Record)
	s.ledger = make(map[string]*domain.Receipt)
	s.attempts = make(map[string]int)
	s.timeoutOnce = make(map[string]time.Duration)
}

// ArmTimeoutOnce makes the next call for operationID time out exactly once.
// An empty operationID arms the next call regardless of identity.
func (s *Server) ArmTimeoutOnce(operationID string, delay time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if delay <= 0 {
		delay = s.defaultDelay
	}
	if operationID == "" {
		operationID = "*"
	}
	s.timeoutOnce[operationID] = delay
}

func (s *Server) SnapshotState() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	records := make([]*Record, 0, len(s.records))
	for _, rec := range s.records {
		cp := *rec
		cp.Data = cloneMap(rec.Data)
		records = append(records, &cp)
	}
	ledger := make([]*domain.Receipt, 0, len(s.ledger))
	for _, receipt := range s.ledger {
		cp := *receipt
		ledger = append(ledger, &cp)
	}
	attempts := make(map[string]int, len(s.attempts))
	for operationID, count := range s.attempts {
		attempts[operationID] = count
	}
	return map[string]any{
		"records":      records,
		"ledger":       ledger,
		"attempts":     attempts,
		"timeoutArmed": keys(s.timeoutOnce),
	}
}

// Apply implements backend.Backend with identity-idempotent mutation.
func (s *Server) Apply(ctx context.Context, req backend.Request) (*domain.Receipt, error) {
	s.mu.Lock()
	if receipt, ok := s.ledger[req.OperationID]; ok {
		s.attempts[req.OperationID]++
		attempt := s.attempts[req.OperationID]
		cp := *receipt
		cp.Duplicate = true
		cp.Attempt = attempt
		cp.ServerTime = s.now().UTC()
		s.mu.Unlock()
		return &cp, nil
	}
	s.attempts[req.OperationID]++
	attempt := s.attempts[req.OperationID]
	delay, shouldTimeout := s.consumeTimeoutLocked(req.OperationID)
	s.mu.Unlock()

	if shouldTimeout {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-timer.C:
			return nil, backend.TimeoutError(fmt.Sprintf(
				"injected one-time timeout for operation %s (attempt %d)", req.OperationID, attempt))
		case <-ctx.Done():
			return nil, &backend.APIError{
				Code: "client_timeout", Message: ctx.Err().Error(), HTTPStatus: 504,
				Retryable: true, Timeout: true, RecordID: req.RecordID,
			}
		}
	}
	return s.applyMutation(req, attempt)
}

func (s *Server) consumeTimeoutLocked(operationID string) (time.Duration, bool) {
	if delay, ok := s.timeoutOnce[operationID]; ok {
		delete(s.timeoutOnce, operationID)
		return delay, true
	}
	if delay, ok := s.timeoutOnce["*"]; ok {
		delete(s.timeoutOnce, "*")
		return delay, true
	}
	return 0, false
}

func (s *Server) applyMutation(req backend.Request, attempt int) (*domain.Receipt, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if receipt, ok := s.ledger[req.OperationID]; ok {
		cp := *receipt
		cp.Duplicate = true
		cp.Attempt = attempt
		return &cp, nil
	}

	rec, exists := s.records[req.RecordID]
	now := s.now().UTC()
	switch req.Kind {
	case domain.KindCreate:
		if exists && !rec.Deleted {
			return nil, &backend.APIError{Code: "record_exists", Message: "record already exists", HTTPStatus: 409, Retryable: false, CurrentVersion: rec.Version, RecordID: req.RecordID}
		}
		if !exists {
			rec = &Record{ID: req.RecordID, Data: make(map[string]any)}
			s.records[req.RecordID] = rec
		}
		rec.Deleted = false
		rec.Version++
		rec.Data = cloneMap(req.Fields)
		rec.UpdatedAt = now

	case domain.KindUpdate:
		if !exists {
			return nil, &backend.APIError{Code: "record_not_found", Message: "record does not exist", HTTPStatus: 404, Retryable: false, RecordID: req.RecordID}
		}
		if rec.Deleted {
			return nil, &backend.APIError{Code: "record_deleted", Message: "record has been deleted", HTTPStatus: 410, Retryable: false, CurrentVersion: rec.Version, RecordID: req.RecordID}
		}
		if req.BaseVersion != rec.Version {
			return nil, backend.VersionConflict(rec.Version, req.RecordID)
		}
		if rec.Data == nil {
			rec.Data = make(map[string]any)
		}
		for key, value := range req.Fields {
			rec.Data[key] = value
		}
		rec.Version++
		rec.UpdatedAt = now

	case domain.KindDelete:
		if !exists {
			return nil, &backend.APIError{Code: "record_not_found", Message: "record does not exist", HTTPStatus: 404, Retryable: false, RecordID: req.RecordID}
		}
		if req.BaseVersion != rec.Version {
			return nil, backend.VersionConflict(rec.Version, req.RecordID)
		}
		rec.Deleted = true
		rec.Version++
		rec.UpdatedAt = now

	default:
		return nil, &backend.APIError{Code: "invalid_operation", Message: "unknown operation kind", HTTPStatus: 400, Retryable: false}
	}

	receipt := &domain.Receipt{
		OperationID: req.OperationID,
		RecordID:    req.RecordID,
		Kind:        req.Kind,
		Version:     rec.Version,
		Applied:     true,
		Duplicate:   false,
		Attempt:     attempt,
		AuditID:     "aud-mock-" + randomSuffix(),
		ServerTime:  now,
	}
	s.ledger[req.OperationID] = receipt
	cp := *receipt
	return &cp, nil
}

func (s *Server) GetRecord(_ context.Context, recordID string) (*backend.RecordSnapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.records[recordID]
	if !ok {
		return nil, &backend.APIError{Code: "record_not_found", Message: "record does not exist", HTTPStatus: 404, RecordID: recordID}
	}
	return &backend.RecordSnapshot{
		ID: rec.ID, Version: rec.Version, Deleted: rec.Deleted,
		Data: cloneMap(rec.Data), UpdatedAt: rec.UpdatedAt.Format(time.RFC3339Nano),
	}, nil
}

func cloneMap(in map[string]any) map[string]any {
	if in == nil {
		return map[string]any{}
	}
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

func keys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

func randomSuffix() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
