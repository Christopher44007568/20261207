package offline

import (
	"encoding/json"
	"net/http"
)

// Server exposes the offline-mode API stubs.
type Server struct {
	store *Store
	viewA *View
	viewB *View
}

func NewServer() *Server {
	return &Server{
		store: NewStore(),
		viewA: NewView("list"),
		viewB: NewView("board"),
	}
}

// Routes registers all stubs on mux.
func (s *Server) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/page", s.handlePage)
	mux.HandleFunc("GET /api/drafts", s.handleDrafts)
	mux.HandleFunc("POST /api/seed", s.handleSeed)
	mux.HandleFunc("POST /api/restore", s.handleRestore)
	mux.HandleFunc("GET /api/external/feed", s.handleFeed)
	mux.HandleFunc("POST /api/history/import", s.handleHistoryImport)
	mux.HandleFunc("GET /api/history", s.handleHistory)
	mux.HandleFunc("PUT /api/history", s.handleHistoryMutate)
	mux.HandleFunc("DELETE /api/history", s.handleHistoryMutate)
	mux.HandleFunc("GET /api/views", s.handleViews)
	mux.HandleFunc("POST /api/views/sync", s.handleViewSync)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func offlineRequested(r *http.Request) bool {
	v := r.URL.Query().Get("offline")
	return v == "1" || v == "true"
}

// handlePage returns the page sample driven by the offline toggle field.
func (s *Server) handlePage(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, BuildPageSample(offlineRequested(r)))
}

func (s *Server) handleDrafts(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.store.Drafts())
}

func (s *Server) handleSeed(w http.ResponseWriter, r *http.Request) {
	var drafts []Draft
	if err := json.NewDecoder(r.Body).Decode(&drafts); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	s.store.Seed(drafts)
	writeJSON(w, http.StatusOK, map[string]int{"seeded": len(drafts)})
}

// handleRestore merges offline drafts on exit. ?fail=1 simulates a restore
// failure so clients can verify they keep using the local version.
func (s *Server) handleRestore(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("fail") == "1" {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "restore failed (simulated)"})
		return
	}
	var req RestoreRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, s.store.Restore(req))
}

// handleFeed is an external-dependency stub: paused while offline.
func (s *Server) handleFeed(w http.ResponseWriter, r *http.Request) {
	if offlineRequested(r) {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error": "external dependency paused in offline mode",
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items": []string{"外部资讯 A", "外部资讯 B", "外部资讯 C"},
	})
}

// handleHistoryImport replays old data into the read-only history log.
func (s *Server) handleHistoryImport(w http.ResponseWriter, r *http.Request) {
	var records []Draft
	if err := json.NewDecoder(r.Body).Decode(&records); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	n := s.store.ImportHistory(records)
	writeJSON(w, http.StatusOK, map[string]any{"imported": n, "readOnly": true})
}

func (s *Server) handleHistory(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.store.History())
}

// handleHistoryMutate rejects writes: imported history stays read-only.
func (s *Server) handleHistoryMutate(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusConflict, map[string]string{"error": ErrHistoryReadOnly.Error()})
}

func (s *Server) viewByName(name string) *View {
	if name == "b" || name == "board" {
		return s.viewB
	}
	return s.viewA
}

func (s *Server) handleViews(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.viewByName(r.URL.Query().Get("which")))
}

// handleViewSync syncs objects into a view; existing IDs are updated in
// place instead of duplicated.
func (s *Server) handleViewSync(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Target  string       `json:"target"`
		Objects []ViewObject `json:"objects"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	dst := s.viewByName(req.Target)
	updated, inserted := SyncViews(dst, nil, req.Objects)
	writeJSON(w, http.StatusOK, map[string]any{
		"updated": updated, "inserted": inserted,
		"total": len(dst.Objects), "view": dst.Name,
	})
}
