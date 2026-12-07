// Package api wires the bounded table store to HTTP handlers while
// preserving the caller's request identity through every response.
package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"

	"tablesummary/internal/table"
)

// RequestIDHeader carries the original request identity across services.
const RequestIDHeader = "X-Request-Id"

const maxBodyBytes = 1 << 20 // 1 MiB cap on untrusted JSON bodies

// Server holds the HTTP routes and their data dependency.
type Server struct {
	store      *table.Store
	mux        *http.ServeMux
	staticRoot string
}

// New constructs the routed server.
func New(store *table.Store, staticRoot string) *Server {
	s := &Server{store: store, mux: http.NewServeMux(), staticRoot: staticRoot}
	s.mux.HandleFunc("GET /health", s.handleHealth)
	s.mux.HandleFunc("GET /api/table/window", s.handleWindow)
	s.mux.HandleFunc("POST /api/table/summary", s.handleSummary)
	s.mux.HandleFunc("POST /api/table/sort", s.handleSort)
	s.mux.HandleFunc("POST /api/table/selection", s.handleSelection)
	if staticRoot != "" {
		fileServer := http.FileServer(http.Dir(staticRoot))
		s.mux.Handle("GET /", fileServer)
	}
	return s
}

// Handler exposes the middleware-wrapped root handler.
func (s *Server) Handler() http.Handler {
	return requestID(recoverPanic(s.mux))
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":   "ok",
		"revision": s.store.Revision(),
	})
}

type windowQuery struct {
	Start int
	Limit int
}

func (s *Server) handleWindow(w http.ResponseWriter, r *http.Request) {
	q := windowQuery{
		Start: atoiDefault(r.URL.Query().Get("start"), 1),
		Limit: atoiDefault(r.URL.Query().Get("limit"), 50),
	}
	snap := s.store.Snapshot()
	window := table.BuildWindow(snap, q.Start, q.Start+q.Limit-1)
	writeJSON(w, http.StatusOK, window)
}

type summaryRequest struct {
	CurrentRow int    `json:"currentRow"`
	CurrentCol string `json:"currentColumn"`
	ViewStart  int    `json:"viewStart"`
	ViewEnd    int    `json:"viewEnd"`
}

func (s *Server) handleSummary(w http.ResponseWriter, r *http.Request) {
	var req summaryRequest
	if err := decodeBody(r, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, err)
		return
	}
	snap := s.store.Snapshot()
	summary := table.BuildSummary(snap, req.CurrentRow, req.CurrentCol,
		req.ViewStart, req.ViewEnd)
	writeJSON(w, http.StatusOK, summary)
}

type sortRequest struct {
	Sort []table.Sort `json:"sort"`
}

func (s *Server) handleSort(w http.ResponseWriter, r *http.Request) {
	var req sortRequest
	if err := decodeBody(r, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, err)
		return
	}
	if len(req.Sort) > 8 {
		writeError(w, r, http.StatusBadRequest, errors.New("sort rules exceed the limit of 8"))
		return
	}
	s.store.SetSort(req.Sort)
	snap := s.store.Snapshot()
	writeJSON(w, http.StatusOK, table.BuildWindow(snap, 1, table.MaxWindowSize))
}

type selectionRequest struct {
	SelectedRows []int `json:"selectedRows"`
}

func (s *Server) handleSelection(w http.ResponseWriter, r *http.Request) {
	var req selectionRequest
	if err := decodeBody(r, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, err)
		return
	}
	if len(req.SelectedRows) > 10000 {
		writeError(w, r, http.StatusBadRequest, errors.New("selection exceeds the limit of 10000 rows"))
		return
	}
	s.store.SetSelection(req.SelectedRows)
	snap := s.store.Snapshot()
	if len(snap.Columns) == 0 {
		writeError(w, r, http.StatusInternalServerError, errors.New("table has no columns"))
		return
	}
	summary := table.BuildSummary(snap, 1, snap.Columns[0].Key, 1, table.MaxWindowSize)
	writeJSON(w, http.StatusOK, summary)
}

func decodeBody(r *http.Request, dst any) error {
	if r.Body == nil {
		return errors.New("request body is required")
	}
	decoder := json.NewDecoder(http.MaxBytesReader(nil, r.Body, maxBodyBytes))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil {
		return errors.New("invalid JSON request: " + err.Error())
	}
	if decoder.More() {
		return errors.New("request body must contain a single JSON object")
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(payload); err != nil {
		log.Printf("write response failed: %v", err)
	}
}

func writeError(w http.ResponseWriter, r *http.Request, status int, err error) {
	// Distinct error shape: failures are never presented as complete data.
	writeJSON(w, status, map[string]any{
		"error":     err.Error(),
		"status":    status,
		"requestId": requestIDFromContext(r.Context()),
	})
}

type requestIDKey struct{}

func requestIDFromContext(ctx context.Context) string {
	id, _ := ctx.Value(requestIDKey{}).(string)
	return id
}

// requestID preserves the inbound X-Request-Id when present, mints one
// otherwise, and echoes it on every response so the original request
// identity is retained end to end.
func requestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := strings.TrimSpace(r.Header.Get(RequestIDHeader))
		if id == "" {
			id = newRequestID()
		}
		w.Header().Set(RequestIDHeader, id)
		ctx := context.WithValue(r.Context(), requestIDKey{}, id)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func recoverPanic(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if recovered := recover(); recovered != nil {
				log.Printf("panic recovered for %s: %v", r.URL.Path, recovered)
				writeError(w, r, http.StatusInternalServerError,
					errors.New("internal server error"))
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func newRequestID() string {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "req-fallback"
	}
	return "req-" + hex.EncodeToString(raw[:])
}

func atoiDefault(raw string, fallback int) int {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return fallback
	}
	negative := false
	if strings.HasPrefix(raw, "-") {
		negative = true
		raw = raw[1:]
	}
	value := 0
	for _, ch := range raw {
		if ch < '0' || ch > '9' {
			return fallback
		}
		value = value*10 + int(ch-'0')
	}
	if negative {
		return -value
	}
	return value
}
