package merge

import (
	"encoding/json"
	"net/http"
)

// ResponseVersion is stamped on every response so local integration
// partners can detect protocol changes.
const ResponseVersion = "1"

// Server exposes the merge engine over HTTP for local integration.
type Server struct {
	engine *Engine
	mux    *http.ServeMux
}

func NewServer(engine *Engine) *Server {
	s := &Server{engine: engine, mux: http.NewServeMux()}
	s.mux.HandleFunc("POST /v1/query", s.handleStartQuery)
	s.mux.HandleFunc("POST /v1/batches", s.handleSubmitBatch)
	s.mux.HandleFunc("GET /v1/results", s.handleResults)
	s.mux.HandleFunc("GET /v1/quarantine", s.handleQuarantine)
	s.mux.HandleFunc("POST /v1/anchor", s.handleSetAnchor)
	s.mux.HandleFunc("GET /v1/anchor", s.handleGetAnchor)
	s.mux.HandleFunc("POST /v1/cleanup", s.handleCleanup)
	s.mux.HandleFunc("POST /v1/sources/remove", s.handleRemoveSource)
	s.mux.HandleFunc("POST /v1/compare", s.handleCompare)
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// Stamp the response version and preserve the original request
	// identity by echoing X-Request-ID back to the caller.
	w.Header().Set("X-Response-Version", ResponseVersion)
	if id := r.Header.Get("X-Request-ID"); id != "" {
		w.Header().Set("X-Request-ID", id)
	}
	s.mux.ServeHTTP(w, r)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]string{"error": err.Error()})
}

func (s *Server) handleStartQuery(w http.ResponseWriter, r *http.Request) {
	var req struct {
		QueryID string `json:"query_id"`
		Version int    `json:"version"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	s.engine.StartQuery(req.QueryID, req.Version)
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleSubmitBatch(w http.ResponseWriter, r *http.Request) {
	var b Batch
	if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if err := s.engine.SubmitBatch(b); err != nil {
		writeErr(w, http.StatusConflict, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleResults(w http.ResponseWriter, r *http.Request) {
	recs, err := s.engine.Results()
	if err != nil {
		writeErr(w, http.StatusConflict, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"records": recs})
}

func (s *Server) handleQuarantine(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"quarantine": s.engine.Quarantine()})
}

func (s *Server) handleSetAnchor(w http.ResponseWriter, r *http.Request) {
	var a Anchor
	if err := json.NewDecoder(r.Body).Decode(&a); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if err := s.engine.SetAnchor(a); err != nil {
		writeErr(w, http.StatusConflict, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleGetAnchor(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"anchor": s.engine.GetAnchor()})
}

func (s *Server) handleCleanup(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"removed": s.engine.Cleanup()})
}

func (s *Server) handleRemoveSource(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Source string `json:"source"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	protected, err := s.engine.RemoveSource(req.Source)
	if err != nil {
		writeErr(w, http.StatusConflict, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"protected": protected})
}

func (s *Server) handleCompare(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SourceView []Record `json:"source_view"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	items, err := s.engine.CompareBatch(req.SourceView)
	if err != nil {
		writeErr(w, http.StatusConflict, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}
