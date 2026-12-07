package server

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"readingmarker/internal/document"
	"readingmarker/internal/marker"
)

const APIVersion = "readingmarker.rm.v1"

type Server struct {
	store     *marker.Store
	webDir    string
	statePath string
	mux       *http.ServeMux
}

func New(webDir, statePath string) *Server {
	if strings.TrimSpace(webDir) == "" {
		webDir = "web"
	}
	documentValue := document.SeedDocument()
	store := marker.NewStore(documentValue)
	if strings.TrimSpace(statePath) != "" {
		snapshot, err := marker.LoadSnapshot(statePath)
		if err == nil {
			marker.RestoreSnapshot(store, snapshot)
		} else if !errors.Is(err, os.ErrNotExist) {
			panic(err)
		} else {
			marker.LoadSeed(store)
		}
	} else {
		marker.LoadSeed(store)
	}
	s := &Server{store: store, webDir: webDir, statePath: statePath, mux: http.NewServeMux()}
	s.routes()
	return s
}

func (s *Server) Handler() http.Handler {
	return s.mux
}

func (s *Server) routes() {
	s.mux.HandleFunc("GET /healthz", s.health)
	s.mux.HandleFunc("GET /api/state", s.getState)
	s.mux.HandleFunc("GET /api/document", s.getDocument)
	s.mux.HandleFunc("GET /api/summary", s.getSummary)

	s.mux.HandleFunc("PUT /api/markers/{paragraphId}", s.setMark)
	s.mux.HandleFunc("POST /api/markers/batch", s.batchMarks)
	s.mux.HandleFunc("POST /api/document/ops", s.editDocument)
	s.mux.HandleFunc("DELETE /api/document/paragraphs/{paragraphId}", s.deleteParagraph)

	s.mux.HandleFunc("POST /api/markers/legacy-import", s.importLegacy)
	s.mux.HandleFunc("GET /api/markers/pending", s.listPending)
	s.mux.HandleFunc("POST /api/markers/pending/{id}/resolve", s.resolvePending)

	s.mux.HandleFunc("POST /api/markers/sessions", s.beginSession)
	s.mux.HandleFunc("GET /api/markers/sessions/active", s.activeSession)
	s.mux.HandleFunc("GET /api/markers/sessions/{id}", s.getSession)
	s.mux.HandleFunc("POST /api/markers/sessions/{id}/drafts/{paragraphId}", s.touchDraft)
	s.mux.HandleFunc("DELETE /api/markers/sessions/{id}/drafts/{paragraphId}", s.discardDraft)
	s.mux.HandleFunc("POST /api/markers/sessions/{id}/commit", s.commitSession)
	s.mux.HandleFunc("POST /api/markers/sessions/{id}/close", s.closeSession)

	s.mux.HandleFunc("POST /api/markers/merge/probe", s.mergeProbe)
	s.mux.HandleFunc("GET /api/markers/conflicts", s.listConflicts)
	s.mux.HandleFunc("POST /api/markers/conflicts/{id}/resolve", s.resolveConflict)

	s.mux.HandleFunc("POST /api/checkpoints", s.createCheckpoint)
	s.mux.HandleFunc("GET /api/checkpoints", s.listCheckpoints)
	s.mux.HandleFunc("POST /api/checkpoints/{id}/rollback", s.rollbackCheckpoint)
	s.mux.HandleFunc("GET /api/rollbacks", s.listRollbacks)

	s.mux.HandleFunc("POST /api/simulator/run", s.runSimulator)
	s.mux.HandleFunc("POST /api/simulator/runs/{id}/retry", s.retryRun)
	s.mux.HandleFunc("GET /api/simulator/runs", s.listRuns)
	s.mux.HandleFunc("GET /api/simulator/runs/{id}", s.getRun)

	s.mux.HandleFunc("GET /", s.serveWeb)
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "apiVersion": APIVersion})
}

func (s *Server) persist() error {
	if strings.TrimSpace(s.statePath) == "" {
		return nil
	}
	return marker.SaveSnapshot(s.statePath, s.store.Snapshot())
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"apiVersion": APIVersion, "data": data})
}

func writeAPIError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"apiVersion": APIVersion,
		"error":      map[string]string{"code": code, "message": message},
	})
}

func decodeBody(r *http.Request, destination any) error {
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(destination); err != nil {
		if errors.Is(err, io.EOF) {
			return nil
		}
		return err
	}
	return nil
}

func (s *Server) serveWeb(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		writeAPIError(w, http.StatusNotFound, "NOT_FOUND", "未知接口")
		return
	}
	requestPath := filepath.Clean("/" + r.URL.Path)
	if requestPath == "/" {
		requestPath = "/index.html"
	}
	webRoot, err := filepath.Abs(s.webDir)
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, "WEB_DIR_INVALID", err.Error())
		return
	}
	filePath := filepath.Join(webRoot, requestPath)
	if !strings.HasPrefix(filePath, webRoot+string(os.PathSeparator)) && filePath != webRoot {
		http.NotFound(w, r)
		return
	}
	if info, statErr := os.Stat(filePath); statErr != nil || info.IsDir() {
		filePath = filepath.Join(webRoot, "index.html")
	}
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeFile(w, r, filePath)
}

func logServerError(handler string, err error) {
	if err != nil {
		log.Printf("%s failed: %v", handler, err)
	}
}
