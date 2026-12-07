package httpapi

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"strconv"
	"time"

	"offlinequeue/internal/backend"
	"offlinequeue/internal/domain"
	"offlinequeue/internal/queue"
)

// Server wires the queue engine, optional mock backend and embedded console.
type Server struct {
	engine      *queue.Engine
	webFS       fs.FS
	mockHandler http.Handler
	mux         *http.ServeMux
}

func NewServer(engine *queue.Engine, webFS fs.FS, mockHandler http.Handler) *Server {
	s := &Server{engine: engine, webFS: webFS, mockHandler: mockHandler, mux: http.NewServeMux()}
	s.routes()
	return s
}

func (s *Server) Handler() http.Handler { return s.mux }

func (s *Server) routes() {
	s.mux.HandleFunc("GET /healthz", s.handleHealth)
	s.mux.HandleFunc("GET /api/state", s.handleState)
	s.mux.HandleFunc("POST /api/operations", s.handleAddOperation)
	s.mux.HandleFunc("POST /api/queue/replay", s.handleReplay)
	s.mux.HandleFunc("POST /api/queue/pause", s.handlePause)
	s.mux.HandleFunc("POST /api/queue/resume", s.handleResume)
	s.mux.HandleFunc("POST /api/queue/discard", s.handleDiscard)
	s.mux.HandleFunc("POST /api/groups/{id}/pause", s.handleGroupPause)
	s.mux.HandleFunc("POST /api/groups/{id}/resume", s.handleGroupResume)
	s.mux.HandleFunc("POST /api/groups/{id}/discard", s.handleGroupDiscard)
	s.mux.HandleFunc("POST /api/operations/{id}/retry", s.handleRetry)
	s.mux.HandleFunc("POST /api/operations/{id}/rebase", s.handleRebase)
	s.mux.HandleFunc("GET /api/audit", s.handleAuditList)
	s.mux.HandleFunc("POST /api/audit/events", s.handleAuditEvent)

	if s.mockHandler != nil {
		s.mux.Handle("/mock/", http.StripPrefix("/mock", s.mockHandler))
	}
	if s.webFS != nil {
		s.mux.Handle("/", http.FileServer(http.FS(s.webFS)))
	} else {
		s.mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/" {
				writeDomainError(w, &queue.Error{Code: "web_disabled", Message: "web console is not embedded", HTTPStatus: http.StatusNotFound})
				return
			}
			http.NotFound(w, r)
		})
	}
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "service": "offline-change-queue", "time": time.Now().UTC(),
		"statePath": s.engine.StatePath(), "auditPath": s.engine.AuditPath(),
	})
}

func (s *Server) handleState(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, envelope{OK: true, Data: s.engine.Snapshot()})
}

func (s *Server) handleAddOperation(w http.ResponseWriter, r *http.Request) {
	var in queue.AddOperationInput
	if err := decodeBody(r, &in); err != nil {
		writeDomainError(w, err)
		return
	}
	op, created, err := s.engine.AddOperation(in)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, status, envelope{OK: true, Data: map[string]any{"operation": op, "created": created}})
}

func (s *Server) handleReplay(w http.ResponseWriter, r *http.Request) {
	var req struct {
		RetryFailed *bool  `json:"retryFailed"`
		EntryID     string `json:"entryId"`
		StageID     string `json:"stageId"`
	}
	if r.Body != nil && r.ContentLength != 0 {
		if err := decodeBody(r, &req); err != nil {
			writeDomainError(w, err)
			return
		}
	}
	retryFailed := true
	if req.RetryFailed != nil {
		retryFailed = *req.RetryFailed
	}
	ctx, cancel := contextWithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	summary, err := s.engine.Run(ctx, queue.ReplayOptions{
		RetryFailed: retryFailed, EntryID: req.EntryID, StageID: req.StageID,
	})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, envelope{OK: true, Data: summary})
}

func (s *Server) handlePause(w http.ResponseWriter, r *http.Request) {
	s.control(w, r, s.engine.Pause)
}

func (s *Server) handleResume(w http.ResponseWriter, r *http.Request) {
	s.control(w, r, s.engine.Resume)
}

func (s *Server) handleDiscard(w http.ResponseWriter, r *http.Request) {
	s.control(w, r, s.engine.Discard)
}

func (s *Server) control(w http.ResponseWriter, r *http.Request, fn func(queue.ControlSelector) (*queue.ControlResult, error)) {
	var sel queue.ControlSelector
	if err := decodeBody(r, &sel); err != nil {
		writeDomainError(w, err)
		return
	}
	result, err := fn(sel)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, envelope{OK: true, Data: result})
}

func (s *Server) handleGroupPause(w http.ResponseWriter, r *http.Request) {
	s.groupControl(w, r, s.engine.Pause)
}

func (s *Server) handleGroupResume(w http.ResponseWriter, r *http.Request) {
	s.groupControl(w, r, s.engine.Resume)
}

func (s *Server) handleGroupDiscard(w http.ResponseWriter, r *http.Request) {
	s.groupControl(w, r, s.engine.Discard)
}

func (s *Server) groupControl(w http.ResponseWriter, r *http.Request, fn func(queue.ControlSelector) (*queue.ControlResult, error)) {
	sel := queue.ControlSelector{GroupIDs: []string{r.PathValue("id")}}
	result, err := fn(sel)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, envelope{OK: true, Data: result})
}

func (s *Server) handleRetry(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	op, err := s.engine.RetryOperation(id)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	ctx, cancel := contextWithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	summary, err := s.engine.Run(ctx, queue.ReplayOptions{RetryFailed: true})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, envelope{OK: true, Data: map[string]any{"operation": op, "summary": summary}})
}

func (s *Server) handleRebase(w http.ResponseWriter, r *http.Request) {
	var body struct {
		BaseVersion *int64 `json:"baseVersion"`
	}
	if r.Body != nil && r.ContentLength != 0 {
		if err := decodeBody(r, &body); err != nil {
			writeDomainError(w, err)
			return
		}
	}
	op, err := s.engine.RebaseOperation(r.Context(), r.PathValue("id"), body.BaseVersion)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	ctx, cancel := contextWithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	summary, err := s.engine.Run(ctx, queue.ReplayOptions{RetryFailed: true})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, envelope{OK: true, Data: map[string]any{"operation": op, "summary": summary}})
}

func (s *Server) handleAuditList(w http.ResponseWriter, r *http.Request) {
	limit := 200
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
			limit = parsed
		}
	}
	events, err := s.engine.AuditEvents(limit)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, envelope{OK: true, Data: events})
}

func (s *Server) handleAuditEvent(w http.ResponseWriter, r *http.Request) {
	var ev domain.AuditEvent
	if err := decodeBody(r, &ev); err != nil {
		writeDomainError(w, err)
		return
	}
	if ev.Kind == "" || ev.Message == "" {
		writeDomainError(w, queue.ErrInvalidInput("kind and message are required"))
		return
	}
	saved, err := s.engine.RecordAudit(ev)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, envelope{OK: true, Data: saved})
}

type envelope struct {
	OK    bool `json:"ok"`
	Data  any  `json:"data,omitempty"`
	Error any  `json:"error,omitempty"`
}

func decodeBody(r *http.Request, dst any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 2<<20))
	if err := dec.Decode(dst); err != nil {
		return queue.ErrInvalidInput("invalid JSON body: " + err.Error())
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeDomainError(w http.ResponseWriter, err error) {
	var qerr *queue.Error
	if errors.As(err, &qerr) {
		writeJSON(w, qerr.HTTPStatus, envelope{OK: false, Error: qerr})
		return
	}
	var apiErr *backend.APIError
	if errors.As(err, &apiErr) {
		status := apiErr.HTTPStatus
		if status == 0 {
			status = http.StatusBadGateway
		}
		writeJSON(w, status, envelope{OK: false, Error: apiErr})
		return
	}
	writeJSON(w, http.StatusInternalServerError, envelope{
		OK: false, Error: &queue.Error{Code: "internal_error", Message: err.Error(), HTTPStatus: http.StatusInternalServerError},
	})
}
