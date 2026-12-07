package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"time"
)

type Server struct {
	registry *Registry
	mux      *http.ServeMux
}

func New(staticDir string) *Server {
	s := &Server{registry: NewRegistry(), mux: http.NewServeMux()}
	s.routes(staticDir)
	return s
}

func (s *Server) Handler() http.Handler { return s.mux }

func (s *Server) routes(staticDir string) {
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("POST /api/tasks", s.handleCreateTask)
	s.mux.HandleFunc("GET /api/tasks/{id}", s.handleGetTask)
	s.mux.HandleFunc("POST /api/tasks/{id}/cancel", s.handleCancelTask)
	s.mux.HandleFunc("GET /api/samples/{businessNo}", s.handleSample)
	if staticDir != "" {
		fs := http.FileServer(http.Dir(staticDir))
		s.mux.Handle("GET /", fs)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

type createTaskRequest struct {
	BusinessNo string `json:"businessNo"`
}

func (s *Server) handleCreateTask(w http.ResponseWriter, r *http.Request) {
	var req createTaskRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body")
		return
	}
	req.BusinessNo = strings.TrimSpace(req.BusinessNo)
	if req.BusinessNo == "" {
		writeError(w, http.StatusBadRequest, "businessNo is required")
		return
	}

	// Detached from the request context: the task keeps running after the
	// create-task response is returned and is canceled explicitly.
	ctx, cancel := context.WithCancel(context.Background())
	now := time.Now()
	task := &Task{
		ID:         newID(),
		BusinessNo: req.BusinessNo,
		Status:     StatusRunning,
		CreatedAt:  now,
		UpdatedAt:  now,
		ctx:        ctx,
		cancel:     cancel,
		doneCh:     make(chan struct{}),
	}
	s.registry.add(task)
	go s.runTask(task)
	copy, _ := s.registry.SafeCopy(task.ID)
	writeJSON(w, http.StatusAccepted, copy)
}

func (s *Server) runTask(task *Task) {
	sample, failedStage, err := LookupSample(task.ctx, task.BusinessNo, nil)

	s.registry.mu.Lock()
	defer s.registry.mu.Unlock()
	if task.Status == StatusCanceled {
		// Cancel already flipped the status and closed the channel; the runner
		// only annotates the stage that was interrupted.
		task.FailedStage = failedStage
		task.Error = task.ctx.Err().Error()
		task.UpdatedAt = time.Now()
		return
	}
	task.UpdatedAt = time.Now()
	if err != nil {
		task.Status = StatusFailed
		task.FailedStage = failedStage
		task.Error = err.Error()
	} else {
		task.Status = StatusSucceeded
		task.Result = sample
	}
	if !task.closed {
		task.closed = true
		close(task.doneCh)
	}
}

func (s *Server) handleGetTask(w http.ResponseWriter, r *http.Request) {
	task, ok := s.registry.SafeCopy(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "task not found")
		return
	}
	writeJSON(w, http.StatusOK, task)
}

func (s *Server) handleCancelTask(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	_, ok := s.registry.Cancel(id)
	if !ok {
		writeError(w, http.StatusNotFound, "task not found")
		return
	}
	copy, exists := s.registry.SafeCopy(id)
	if !exists {
		writeError(w, http.StatusNotFound, "task not found")
		return
	}
	writeJSON(w, http.StatusOK, copy)
}

func (s *Server) handleSample(w http.ResponseWriter, r *http.Request) {
	businessNo := strings.TrimSpace(r.PathValue("businessNo"))
	sample, _, err := LookupSample(r.Context(), businessNo, nil)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, sample)
}

func newID() string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		log.Printf("rand failed: %v", err)
		return hex.EncodeToString([]byte(time.Now().String()))
	}
	return hex.EncodeToString(b)
}
