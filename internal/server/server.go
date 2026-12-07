// Package server wires the budget domain logic and the task store to a
// stdlib HTTP handler. It also serves the browser UI under /web.
package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"readingbudget/internal/budget"
	"readingbudget/internal/store"
)

// Server holds the dependencies shared by every handler.
type Server struct {
	Store  *store.Store
	WebDir string
	Mux    *http.ServeMux
}

// New builds the routed mux.
func New(st *store.Store, webDir string) *Server {
	s := &Server{Store: st, WebDir: webDir, Mux: http.NewServeMux()}
	s.routes()
	return s
}

func (s *Server) routes() {
	s.Mux.HandleFunc("GET /api/version", s.handleVersion)
	s.Mux.HandleFunc("GET /api/samples", s.handleSamples)
	s.Mux.HandleFunc("POST /api/budget/evaluate", s.handleEvaluate)

	s.Mux.HandleFunc("POST /api/tasks", s.handleCreateTask)
	s.Mux.HandleFunc("GET /api/tasks", s.handleListTasks)
	s.Mux.HandleFunc("GET /api/tasks/{id}", s.handleGetTask)
	s.Mux.HandleFunc("POST /api/tasks/{id}/epoch", s.handleBumpEpoch)
	s.Mux.HandleFunc("POST /api/tasks/{id}/snapshots", s.handleAddSnapshot)
	s.Mux.HandleFunc("POST /api/tasks/{id}/complete", s.handleComplete)
	s.Mux.HandleFunc("PUT /api/tasks/{id}/draft", s.handleSaveDraft)
	s.Mux.HandleFunc("GET /api/tasks/{id}/draft", s.handleRecoverDraft)
	s.Mux.HandleFunc("DELETE /api/tasks/{id}/draft", s.handleDeleteDraft)

	if s.WebDir != "" {
		s.Mux.Handle("GET /", http.FileServer(http.Dir(s.WebDir)))
	}
}

func (s *Server) handleVersion(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	client, required := q.Get("client"), q.Get("required")
	vc, err := budget.ParseVersion(client)
	if err != nil {
		writeError(w, http.StatusBadRequest, "client version invalid: "+err.Error())
		return
	}
	resp := map[string]any{"client": vc.Raw, "required": required}
	if strings.TrimSpace(required) != "" {
		vr, err := budget.ParseVersion(required)
		if err != nil {
			writeError(w, http.StatusBadRequest, "required version invalid: "+err.Error())
			return
		}
		cmp := vc.Compare(vr)
		resp["compare"] = cmp
		resp["satisfies"] = cmp >= 0
	} else {
		resp["compare"] = nil
		resp["satisfies"] = true
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleSamples(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, budget.BoundarySamples())
}

func (s *Server) handleEvaluate(w http.ResponseWriter, r *http.Request) {
	var req budget.EvaluateRequest
	if !decode(w, r, &req) {
		return
	}
	writeJSON(w, http.StatusOK, budget.Evaluate(req))
}

func (s *Server) handleCreateTask(w http.ResponseWriter, r *http.Request) {
	var f store.Filter
	if !decode(w, r, &f) {
		return
	}
	writeJSON(w, http.StatusCreated, s.Store.CreateTask(f))
}

func (s *Server) handleListTasks(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.Store.ListHistory())
}

func (s *Server) handleGetTask(w http.ResponseWriter, r *http.Request) {
	t, err := s.Store.GetTask(r.PathValue("id"))
	if !writeStoreError(w, err) {
		writeJSON(w, http.StatusOK, t)
	}
}

func (s *Server) handleBumpEpoch(w http.ResponseWriter, r *http.Request) {
	epoch, err := s.Store.BumpEpoch(r.PathValue("id"))
	if !writeStoreError(w, err) {
		writeJSON(w, http.StatusOK, map[string]any{"activeEpoch": epoch})
	}
}

func (s *Server) handleAddSnapshot(w http.ResponseWriter, r *http.Request) {
	var snap store.Snapshot
	if !decode(w, r, &snap) {
		return
	}
	t, err := s.Store.AddSnapshot(r.PathValue("id"), snap)
	if !writeStoreError(w, err) {
		writeJSON(w, http.StatusCreated, t)
	}
}

func (s *Server) handleComplete(w http.ResponseWriter, r *http.Request) {
	t, err := s.Store.CompleteTask(r.PathValue("id"))
	if !writeStoreError(w, err) {
		writeJSON(w, http.StatusOK, t)
	}
}

func (s *Server) handleSaveDraft(w http.ResponseWriter, r *http.Request) {
	var d store.Draft
	if !decode(w, r, &d) {
		return
	}
	if d.TaskID != r.PathValue("id") {
		writeError(w, http.StatusBadRequest, store.ErrDraftMismatch.Error())
		return
	}
	saved, err := s.Store.SaveDraft(d)
	if !writeStoreError(w, err) {
		writeJSON(w, http.StatusOK, saved)
	}
}

func (s *Server) handleRecoverDraft(w http.ResponseWriter, r *http.Request) {
	t, d, err := s.Store.RecoverDraft(r.PathValue("id"))
	if !writeStoreError(w, err) {
		writeJSON(w, http.StatusOK, map[string]any{"task": t, "draft": d})
	}
}

func (s *Server) handleDeleteDraft(w http.ResponseWriter, r *http.Request) {
	if !writeStoreError(w, s.Store.DeleteDraft(r.PathValue("id"))) {
		w.WriteHeader(http.StatusNoContent)
	}
}

func decode(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body: "+err.Error())
		return false
	}
	return true
}

func writeStoreError(w http.ResponseWriter, err error) bool {
	if err == nil {
		return false
	}
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, store.ErrHistoryLocked), errors.Is(err, store.ErrEpochRejected),
		errors.Is(err, store.ErrEpochFuture), errors.Is(err, store.ErrDraftMismatch):
		writeError(w, http.StatusConflict, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, err.Error())
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
