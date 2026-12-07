package offlinepack

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"time"
)

type Server struct {
	Engine *Engine
	Jobs   *JobManager
	Mux    *http.ServeMux
}

func NewServer(engine *Engine) *Server {
	s := &Server{Engine: engine, Jobs: NewJobManager(), Mux: http.NewServeMux()}
	mux := s.Mux
	mux.HandleFunc("GET /healthz", s.handleHealth)
	mux.HandleFunc("GET /api/offline-review", s.handleOfflineReview)
	mux.HandleFunc("GET /api/queue", s.handleGetQueue)
	mux.HandleFunc("POST /api/queue/reorder", s.handleReorder)
	mux.HandleFunc("GET /api/records", s.handleRecords)
	mux.HandleFunc("GET /api/history", s.handleHistory)
	mux.HandleFunc("POST /api/validate", s.handleValidate)
	mux.HandleFunc("POST /api/materials/{id}/replace", s.handleReplaceMaterial)
	mux.HandleFunc("POST /api/history/archive-expired", s.handleArchiveExpired)
	mux.HandleFunc("POST /api/exports", s.handleStartExport)
	mux.HandleFunc("GET /api/jobs/{id}", s.handleGetJob)
	mux.HandleFunc("POST /api/jobs/{id}/cancel", s.handleCancelJob)
	mux.HandleFunc("GET /api/builds/{id}", s.handleGetBuild)
	mux.HandleFunc("POST /api/builds/{id}/resume", s.handleResumeBuild)
	mux.HandleFunc("POST /api/builds/{id}/cancel", s.handleCancelBuild)
	mux.HandleFunc("GET /api/builds/{id}/download", s.handleDownloadBuild)
	mux.HandleFunc("/", s.handleRoot)
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.Mux.ServeHTTP(w, r)
}

func (s *Server) ListenAndServe(addr string) error {
	log.Printf("offline approval pack queue listening on http://%s", addr)
	return http.ListenAndServe(addr, s)
}

func (s *Server) handleRoot(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		writeError(w, http.StatusNotFound, "route not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"service": "offline-pack",
		"stage":   "offline-review",
		"endpoints": []string{
			"GET /api/offline-review", "GET /api/queue", "POST /api/queue/reorder",
			"POST /api/validate", "POST /api/exports", "GET /api/jobs/{id}",
			"POST /api/jobs/{id}/cancel", "POST /api/builds/{id}/resume",
			"POST /api/history/archive-expired", "POST /api/materials/{id}/replace",
		},
	})
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "time": s.Engine.now()})
}

func (s *Server) handleOfflineReview(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.Engine.OfflineReviewMock())
}

func (s *Server) handleGetQueue(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.Engine.QueueView())
}

func (s *Server) handleReorder(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Order []string `json:"order"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.Engine.Reorder(body.Order); err != nil {
		writeEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "queue": s.Engine.QueueView()})
}

func (s *Server) handleRecords(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"records": s.Engine.Records()})
}

func (s *Server) handleHistory(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"history": s.Engine.History()})
}

func (s *Server) handleValidate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		InstructionID string `json:"instructionId"`
		Reason        string `json:"reason"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.InstructionID != "" {
		record, err := s.Engine.ValidateInstruction(body.InstructionID, body.Reason, "")
		if err != nil {
			writeEngineError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"records": []ValidationRecord{record}})
		return
	}
	records, err := s.Engine.ValidateQueue()
	if err != nil {
		writeEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"records": records})
}

func (s *Server) handleReplaceMaterial(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Content       string     `json:"content"`
		ContentBase64 string     `json:"contentBase64"`
		FileName      string     `json:"fileName"`
		MIMEType      string     `json:"mimeType"`
		Confirmed     *bool      `json:"confirmed"`
		ExpiresAt     *time.Time `json:"expiresAt"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	content := []byte(body.Content)
	if body.ContentBase64 != "" {
		decoded, err := base64.StdEncoding.DecodeString(body.ContentBase64)
		if err != nil {
			writeError(w, http.StatusBadRequest, "contentBase64 is not valid base64")
			return
		}
		content = decoded
	}
	if len(content) == 0 {
		writeError(w, http.StatusBadRequest, "material content is required")
		return
	}
	confirmed := true
	if body.Confirmed != nil {
		confirmed = *body.Confirmed
	}
	version, affected, records, err := s.Engine.ReplaceMaterial(r.PathValue("id"), ReplaceMaterialInput{
		Content: content, FileName: body.FileName, MIMEType: body.MIMEType,
		Confirmed: confirmed, ExpiresAt: body.ExpiresAt,
	})
	if err != nil {
		writeEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status": "ok", "version": version,
		"affectedInstructions": affected, "validationRecords": records,
	})
}

func (s *Server) handleArchiveExpired(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Now *time.Time `json:"now"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var now time.Time
	if body.Now != nil {
		now = *body.Now
	}
	entries, records, err := s.Engine.ArchiveExpired(now)
	if err != nil {
		writeEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"archived": entries, "validationRecords": records})
}

func (s *Server) handleStartExport(w http.ResponseWriter, _ *http.Request) {
	build, err := s.Engine.CreateBuild()
	if err != nil {
		writeEngineError(w, err)
		return
	}
	job := s.Jobs.StartBuildJob(s.Engine, build.ID)
	writeJSON(w, http.StatusAccepted, map[string]any{"job": job, "build": build})
}

func (s *Server) handleGetJob(w http.ResponseWriter, r *http.Request) {
	job, ok := s.Jobs.Get(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "job not found")
		return
	}
	writeJSON(w, http.StatusOK, job)
}

func (s *Server) handleCancelJob(w http.ResponseWriter, r *http.Request) {
	if !s.Jobs.Cancel(r.PathValue("id")) {
		writeError(w, http.StatusNotFound, "active job not found")
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]string{"status": "canceling"})
}

func (s *Server) handleGetBuild(w http.ResponseWriter, r *http.Request) {
	build, err := s.Engine.GetBuild(r.PathValue("id"))
	if err != nil {
		writeEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, build)
}

func (s *Server) handleResumeBuild(w http.ResponseWriter, r *http.Request) {
	buildID := r.PathValue("id")
	if _, err := s.Engine.GetBuild(buildID); err != nil {
		writeEngineError(w, err)
		return
	}
	job := s.Jobs.StartBuildJob(s.Engine, buildID)
	writeJSON(w, http.StatusAccepted, map[string]any{"job": job})
}

func (s *Server) handleCancelBuild(w http.ResponseWriter, r *http.Request) {
	if !s.Jobs.CancelBuild(r.PathValue("id")) {
		writeError(w, http.StatusNotFound, "active build job not found")
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]string{"status": "canceling"})
}

func (s *Server) handleDownloadBuild(w http.ResponseWriter, r *http.Request) {
	build, err := s.Engine.GetBuild(r.PathValue("id"))
	if err != nil {
		writeEngineError(w, err)
		return
	}
	if build.ArtifactRel == "" {
		writeError(w, http.StatusConflict, "build has no finalized artifact")
		return
	}
	abs, err := s.Engine.Resolve(build.ArtifactRel)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s.zip"`, build.ID))
	http.ServeFile(w, r, abs)
}

func decodeJSON(r *http.Request, target any) error {
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(target); err != nil {
		if errors.Is(err, io.EOF) {
			return nil
		}
		return fmt.Errorf("invalid JSON body: %w", err)
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]any{"error": message})
}

func writeEngineError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, ErrBadRequest):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, ErrConflict):
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, ErrCanceled):
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, ErrNothingToExport):
		writeError(w, http.StatusUnprocessableEntity, err.Error())
	default:
		log.Printf("request failed: %v", err)
		writeError(w, http.StatusInternalServerError, err.Error())
	}
}
