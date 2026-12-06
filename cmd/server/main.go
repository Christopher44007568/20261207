// Command server is the Go backend process for offline search index
// maintenance. Besides the CRUD/query API it exposes /fallback, the
// exception-flow fallback data (raw records, index health, rebuild gaps,
// draft states) that the frontend uses for reconciliation.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"log"
	"net/http"

	"offlineindex"
)

type server struct {
	store *offlineindex.Store
	index *offlineindex.Index
	reg   *offlineindex.Registry
}

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	flag.Parse()

	store := offlineindex.NewStore()
	idx := offlineindex.NewIndex(store)
	s := &server{store: store, index: idx, reg: offlineindex.NewRegistry()}
	s.reg.GetOrCreate("default", idx)

	mux := http.NewServeMux()
	mux.HandleFunc("POST /records", s.putRecord)
	mux.HandleFunc("DELETE /records/{id}", s.deleteRecord)
	mux.HandleFunc("GET /query", s.query)
	mux.HandleFunc("POST /index/rebuild", s.rebuild)
	mux.HandleFunc("GET /index/status", s.status)
	mux.HandleFunc("GET /fallback", s.fallback)

	log.Printf("offline search index backend listening on %s", *addr)
	log.Fatal(http.ListenAndServe(*addr, mux))
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func (s *server) putRecord(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID   string `json:"id"`
		Body string `json:"body"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.ID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid record"})
		return
	}
	s.index.Add(body.ID, body.Body)
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *server) deleteRecord(w http.ResponseWriter, r *http.Request) {
	s.index.Delete(r.PathValue("id"))
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *server) query(w http.ResponseWriter, r *http.Request) {
	recs, err := s.index.Query(r.URL.Query().Get("q"))
	if errors.Is(err, offlineindex.ErrIndexCorrupted) {
		writeJSON(w, http.StatusConflict, map[string]string{
			"error": "index corrupted; raw records preserved, call POST /index/rebuild",
		})
		return
	}
	writeJSON(w, http.StatusOK, recs)
}

func (s *server) rebuild(w http.ResponseWriter, r *http.Request) {
	if err := s.index.Rebuild(); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{
			"error": err.Error(),
			"gaps":  s.index.Gaps(),
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *server) status(w http.ResponseWriter, r *http.Request) {
	st, version := s.index.Status()
	writeJSON(w, http.StatusOK, map[string]any{
		"status":  st,
		"version": version,
		"gaps":    s.index.Gaps(),
	})
}

// fallback returns the exception-flow fallback data for reconciliation:
// the preserved raw records, index health, rebuild gaps, and every
// maintenance draft state, so the frontend can verify that a locally
// completed draft actually matches what the backend has synced.
func (s *server) fallback(w http.ResponseWriter, r *http.Request) {
	st, version := s.index.Status()
	m, _ := s.reg.Get("default")
	draftState, failedStep, failErr := m.State()
	resp := map[string]any{
		"rawRecords": s.store.All(),
		"index": map[string]any{
			"status":  st,
			"version": version,
			"gaps":    s.index.Gaps(),
		},
		"draft": map[string]any{
			"state":      draftState,
			"failedStep": failedStep,
		},
	}
	if failErr != nil {
		resp["draft"].(map[string]any)["error"] = failErr.Error()
	}
	writeJSON(w, http.StatusOK, resp)
}
