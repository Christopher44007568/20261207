package api

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/local/multitab-audit/internal/service"
	"github.com/local/multitab-audit/internal/store"
)

type Server struct {
	svc   *service.Service
	store *store.Store
	mux   *http.ServeMux
}

func NewServer(svc *service.Service, st *store.Store) *Server {
	s := &Server{svc: svc, store: st, mux: http.NewServeMux()}
	s.routes()
	return s
}

func (s *Server) Handler() http.Handler { return s.mux }

func (s *Server) routes() {
	m := s.mux
	m.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	m.HandleFunc("POST /v1/batches", s.idempotent(s.createBatch))
	m.HandleFunc("GET /v1/batches", s.listBatches)
	m.HandleFunc("GET /v1/batches/{batchID}", s.getBatch)
	m.HandleFunc("POST /v1/batches/{batchID}/records", s.idempotent(s.addRecords))

	m.HandleFunc("POST /v1/windows", s.idempotent(s.registerWindow))
	m.HandleFunc("GET /v1/batches/{batchID}/windows", s.listWindows)
	m.HandleFunc("POST /v1/windows/{windowID}/heartbeat", s.idempotent(s.heartbeat))
	m.HandleFunc("POST /v1/windows/{windowID}/offline", s.idempotent(s.markOffline))
	m.HandleFunc("POST /v1/windows/{windowID}/reconnect", s.reconnect)
	m.HandleFunc("GET /v1/windows/{windowID}/evidence/{recordID}", s.evidence)

	m.HandleFunc("POST /v1/windows/{windowID}/submissions", s.idempotent(s.submit))

	m.HandleFunc("GET /v1/batches/{batchID}/audit", s.audit)
	m.HandleFunc("POST /v1/batches/{batchID}/adjudications", s.idempotent(s.adjudicate))
	m.HandleFunc("POST /v1/batches/{batchID}/adjudications/bulk", s.idempotent(s.adjudicateBulk))
	m.HandleFunc("POST /v1/batches/{batchID}/records/{recordID}/restore", s.idempotent(s.restore))
	m.HandleFunc("GET /v1/batches/{batchID}/adjudications", s.listAdjudications)

	m.HandleFunc("POST /v1/batches/{batchID}/merges", s.idempotent(s.createMerge))
	m.HandleFunc("GET /v1/batches/{batchID}/merges", s.listMerges)
	m.HandleFunc("GET /v1/merges/{mergeID}", s.getMerge)
	m.HandleFunc("POST /v1/merges/{mergeID}/commit", s.idempotent(s.commitMerge))
	m.HandleFunc("POST /v1/merges/{mergeID}/cancel", s.idempotent(s.cancelMerge))
}

type apiError struct {
	Error string `json:"error"`
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if body != nil {
		_ = json.NewEncoder(w).Encode(body)
	}
}

func writeError(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, apiError{Error: err.Error()})
}

func mapError(err error) int {
	switch {
	case errors.Is(err, service.ErrNotFound):
		return http.StatusNotFound
	case errors.Is(err, service.ErrValidation):
		return http.StatusBadRequest
	case errors.Is(err, service.ErrConflict):
		return http.StatusConflict
	case errors.Is(err, service.ErrMergeStale):
		return http.StatusConflict
	default:
		return http.StatusInternalServerError
	}
}
