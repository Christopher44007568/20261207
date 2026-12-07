// Package server exposes the simulator and manager over HTTP and serves the
// static web component demo.
package server

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"sync"
	"time"

	"slotfallback/internal/manager"
	"slotfallback/internal/simulator"
)

// DeclaredSlots is the component's slot contract.
var DeclaredSlots = []string{"header", "banner", "content", "footer"}

// Server wires the simulator, manager and static files together.
type Server struct {
	mgr *manager.Manager
	sim *simulator.Simulator

	mu          sync.Mutex
	subscribers map[chan manager.Snapshot]struct{}
	staticDir   string
}

// New builds a server with one shared simulator/manager pair.
func New(staticDir string, seed int64) *Server {
	return &Server{
		mgr:         manager.New(DeclaredSlots),
		sim:         simulator.New(seed, time.Now().UnixMilli()),
		subscribers: map[chan manager.Snapshot]struct{}{},
		staticDir:   staticDir,
	}
}

// Handler registers all routes.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/slots", s.handleSlots)
	mux.HandleFunc("GET /api/snapshot", s.handleSnapshot)
	mux.HandleFunc("POST /api/entries", s.handleEntries)
	mux.HandleFunc("POST /api/simulate", s.handleSimulate)
	mux.HandleFunc("POST /api/replay", s.handleReplay)
	mux.HandleFunc("POST /api/repair/{entry_id}", s.handleRepair)
	mux.HandleFunc("GET /api/stream", s.handleStream)
	mux.Handle("/", http.FileServer(http.Dir(s.staticDir)))
	return mux
}

func (s *Server) handleSlots(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"slots": DeclaredSlots})
}

func (s *Server) handleSnapshot(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.mgr.Snapshot())
}

func (s *Server) handleEntries(w http.ResponseWriter, r *http.Request) {
	var entries []simulator.Entry
	if err := json.NewDecoder(r.Body).Decode(&entries); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	statuses := s.mgr.ProcessAll(entries)
	s.broadcast()
	writeJSON(w, http.StatusOK, map[string]any{"statuses": statuses, "snapshot": s.mgr.Snapshot()})
}

func (s *Server) handleSimulate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		N int `json:"n"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.N <= 0 {
		req.N = 4
	}
	entries := s.sim.Batch(DeclaredSlots, req.N)
	statuses := s.mgr.ProcessAll(entries)
	s.broadcast()
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries, "statuses": statuses, "snapshot": s.mgr.Snapshot()})
}

func (s *Server) handleReplay(w http.ResponseWriter, r *http.Request) {
	var original simulator.Entry
	if err := json.NewDecoder(r.Body).Decode(&original); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	replay := s.sim.Replay(original)
	status := s.mgr.Process(replay)
	s.broadcast()
	writeJSON(w, http.StatusOK, map[string]any{"entry": replay, "status": status, "snapshot": s.mgr.Snapshot()})
}

func (s *Server) handleRepair(w http.ResponseWriter, r *http.Request) {
	entryID := r.PathValue("entry_id")
	if !s.mgr.ResolveRepair(entryID) {
		http.Error(w, "repair item not found", http.StatusNotFound)
		return
	}
	s.broadcast()
	writeJSON(w, http.StatusOK, s.mgr.Snapshot())
}

// EdgeCases seeds the fixed boundary batch used by repeatable end-to-end tests.
func (s *Server) SeedEdgeCases() []simulator.Entry {
	declared := map[string]bool{}
	for _, name := range DeclaredSlots {
		declared[name] = true
	}
	entries := s.sim.EdgeCases(declared)
	s.mgr.ProcessAll(entries)
	s.broadcast()
	return entries
}

func (s *Server) handleStream(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	ch := make(chan manager.Snapshot, 4)
	s.mu.Lock()
	s.subscribers[ch] = struct{}{}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.subscribers, ch)
		s.mu.Unlock()
	}()

	flusher, _ := w.(http.Flusher)
	writeSSE(w, "snapshot", s.mgr.Snapshot())
	if flusher != nil {
		flusher.Flush()
	}
	for {
		select {
		case snap := <-ch:
			writeSSE(w, "snapshot", snap)
			if flusher != nil {
				flusher.Flush()
			}
		case <-r.Context().Done():
			return
		}
	}
}

func (s *Server) broadcast() {
	snap := s.mgr.Snapshot()
	s.mu.Lock()
	defer s.mu.Unlock()
	for ch := range s.subscribers {
		select {
		case ch <- snap:
		default:
			log.Printf("dropping slow SSE update (revision %d)", snap.Revision)
		}
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Printf("write json: %v", err)
	}
}

func writeSSE(w http.ResponseWriter, event string, v any) {
	payload, err := json.Marshal(v)
	if err != nil {
		return
	}
	fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, payload)
}
