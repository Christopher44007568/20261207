package stateapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	DefaultVersion = 2
	MaxDelay       = 10 * time.Second
)

type StateResponse struct {
	RequestID        string           `json:"requestId"`
	RequestedVersion int              `json:"requestedVersion"`
	ComponentVersion int              `json:"componentVersion"`
	Snapshot         map[string]any   `json:"snapshot"`
	Data             []map[string]any `json:"data"`
}

type CancelResponse struct {
	RequestID string `json:"requestId"`
	Cancelled bool   `json:"cancelled"`
}

type ErrorResponse struct {
	Error string `json:"error"`
}

type Server struct {
	mu       sync.Mutex
	active   map[string]context.CancelFunc
	requests atomic.Uint64
}

func NewServer() *Server {
	return &Server{active: make(map[string]context.CancelFunc)}
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	switch {
	case r.URL.Path == "/api/health":
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	case r.URL.Path == "/api/component-state":
		s.handleComponentState(w, r)
	case strings.HasPrefix(r.URL.Path, "/api/component-state/") &&
		strings.HasSuffix(r.URL.Path, "/cancel"):
		s.handleCancel(w, r)
	default:
		writeJSON(w, http.StatusNotFound, ErrorResponse{Error: "not found"})
	}
}

func (s *Server) handleComponentState(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, ErrorResponse{
			Error: "method not allowed",
		})
		return
	}
	version, err := parseVersion(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: err.Error()})
		return
	}
	delay := parseDelay(r)
	requestID := r.URL.Query().Get("requestId")
	if requestID == "" {
		requestID = fmt.Sprintf("req-%d-%d", time.Now().UnixNano(), s.requests.Add(1))
	}

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	s.mu.Lock()
	if _, exists := s.active[requestID]; exists {
		s.mu.Unlock()
		writeJSON(w, http.StatusConflict, ErrorResponse{
			Error: "request id already active",
		})
		return
	}
	s.active[requestID] = cancel
	s.mu.Unlock()
	defer s.release(requestID)

	if delay > 0 {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-timer.C:
		case <-ctx.Done():
			writeJSON(w, 499, ErrorResponse{Error: "request cancelled"})
			return
		}
	}
	if ctx.Err() != nil {
		writeJSON(w, 499, ErrorResponse{Error: "request cancelled"})
		return
	}

	fixture, ok := fixtures[version]
	if !ok {
		writeJSON(w, http.StatusNotFound, ErrorResponse{
			Error: fmt.Sprintf("no component state for version %d", version),
		})
		return
	}
	writeJSON(w, http.StatusOK, StateResponse{
		RequestID:        requestID,
		RequestedVersion: version,
		ComponentVersion: version,
		Snapshot:         fixture.Snapshot,
		Data:             fixture.Data,
	})
}

func (s *Server) handleCancel(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodDelete {
		writeJSON(w, http.StatusMethodNotAllowed, ErrorResponse{
			Error: "method not allowed",
		})
		return
	}
	requestID := strings.TrimSuffix(
		strings.TrimPrefix(r.URL.Path, "/api/component-state/"),
		"/cancel",
	)
	requestID = strings.TrimSuffix(requestID, "/")

	s.mu.Lock()
	cancel, ok := s.active[requestID]
	s.mu.Unlock()
	if ok {
		cancel()
	}
	writeJSON(w, http.StatusOK, CancelResponse{
		RequestID: requestID,
		Cancelled: ok,
	})
}

func (s *Server) release(requestID string) {
	s.mu.Lock()
	delete(s.active, requestID)
	s.mu.Unlock()
}

func parseVersion(r *http.Request) (int, error) {
	raw := r.URL.Query().Get("version")
	if raw == "" {
		return DefaultVersion, nil
	}
	version, err := strconv.Atoi(raw)
	if err != nil || version < 1 {
		return 0, fmt.Errorf("version must be a positive integer")
	}
	return version, nil
}

func parseDelay(r *http.Request) time.Duration {
	raw := r.URL.Query().Get("delayMs")
	milliseconds, err := strconv.Atoi(raw)
	if err != nil || milliseconds <= 0 {
		return 0
	}
	delay := time.Duration(milliseconds) * time.Millisecond
	if delay > MaxDelay {
		return MaxDelay
	}
	return delay
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
