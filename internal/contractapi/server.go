package contractapi

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type Server struct {
	store  *Store
	webDir string
	now    func() time.Time
}

func NewServer(webDir string) *Server {
	return &Server{
		store:  NewStore(),
		webDir: webDir,
		now:    time.Now,
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.handleHealth)
	mux.HandleFunc("GET /api/contract/self-loop/sample", s.handleSample)
	mux.HandleFunc("GET /api/self-loop/state", s.handleState)
	mux.HandleFunc("GET /api/self-loop/checkpoints", s.handleListCheckpoints)
	mux.HandleFunc("POST /api/self-loop/checkpoints", s.handleCreateCheckpoint)
	mux.HandleFunc("POST /api/self-loop/modify", s.handleModify)
	mux.HandleFunc("POST /api/self-loop/checkpoints/{id}/rollback", s.handleRollback)

	if s.webDir != "" {
		fileServer := http.FileServer(http.Dir(s.webDir))
		mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/api/") {
				writeError(w, http.StatusNotFound, "NOT_FOUND", "unknown API route")
				return
			}
			fileServer.ServeHTTP(w, r)
		})
	}

	return loggingMiddleware(mux)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, code string, message string) {
	writeJSON(w, status, ErrorResponse{Error: message, Code: code, Status: status})
}

func writeStoreError(w http.ResponseWriter, err error) {
	var storeError *StoreError
	if errors.As(err, &storeError) {
		writeError(w, storeError.Status, storeError.Code, storeError.Message)
		return
	}
	log.Printf("contractapi internal error: %v", err)
	writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "internal server error")
}

func decodeJSON(r *http.Request, destination any) error {
	decoder := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20))
	if err := decoder.Decode(destination); err != nil {
		return badRequest("invalid JSON body: " + err.Error())
	}
	return nil
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"service": "versioned-event-contract-loop",
		"time":    s.now().UTC(),
	})
}

func (s *Server) handleSample(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	version := 2
	if raw := query.Get("version"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed <= 0 {
			writeError(w, http.StatusBadRequest, "BAD_REQUEST", "version must be a positive integer")
			return
		}
		version = parsed
	}
	sample := BuildSample(query.Get("componentId"), version, query.Get("scenario"), s.now())
	writeJSON(w, http.StatusOK, sample)
}

func (s *Server) handleState(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.store.State())
}

func (s *Server) handleListCheckpoints(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"checkpoints": s.store.ListCheckpoints()})
}

func (s *Server) handleCreateCheckpoint(w http.ResponseWriter, r *http.Request) {
	var request CreateCheckpointRequest
	if r.Body != nil {
		if err := decodeJSON(r, &request); err != nil {
			writeStoreError(w, err)
			return
		}
	}
	checkpoint := s.store.CreateCheckpoint(request)
	writeJSON(w, http.StatusCreated, map[string]any{"checkpoint": checkpoint})
}

func (s *Server) handleModify(w http.ResponseWriter, r *http.Request) {
	var request ModifyRequest
	if err := decodeJSON(r, &request); err != nil {
		writeStoreError(w, err)
		return
	}
	response, err := s.store.Modify(request)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *Server) handleRollback(w http.ResponseWriter, r *http.Request) {
	checkpointID := r.PathValue("id")
	response, err := s.store.Rollback(checkpointID)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, response)
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (recorder *statusRecorder) WriteHeader(status int) {
	recorder.status = status
	recorder.ResponseWriter.WriteHeader(status)
}

func loggingMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		recorder := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(recorder, r)
		log.Printf("%s %s -> %d (%s)", r.Method, r.URL.RequestURI(), recorder.status, time.Since(started).Round(time.Millisecond))
	})
}
