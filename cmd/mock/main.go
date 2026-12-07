package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"permissionguide/internal/simulator"
)

type server struct {
	store      *simulator.Store
	staticRoot string
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8090", "HTTP listen address")
	staticRoot := flag.String("static", "web", "directory containing the browser UI")
	printScenario := flag.String("print-scenario", "", "print timeout failure candidates and exit")
	flag.Parse()

	if *printScenario != "" {
		printFailureBranches(*printScenario)
		return
	}

	srv := &server{
		store:      simulator.NewStore(),
		staticRoot: *staticRoot,
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", srv.health)
	mux.HandleFunc("POST /api/simulations", srv.startSimulation)
	mux.HandleFunc("GET /api/simulations/{id}", srv.getSimulation)
	mux.HandleFunc("DELETE /api/simulations/{id}", srv.cancelSimulation)
	mux.HandleFunc("GET /api/failure-branches", srv.failureBranches)
	mux.Handle("/", srv.staticHandler())

	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           withLogging(mux),
		ReadHeaderTimeout: 5 * time.Second,
	}

	log.Printf("permission guide simulator listening on http://%s", *addr)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(shutdownCtx)
	}()
	if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

func printFailureBranches(capability string) {
	branches := simulator.FailureBranches(capability)
	payload := map[string]any{
		"capability":      capability,
		"failureBranches": branches,
		"generatedAt":     time.Now().UTC(),
	}
	encoded, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(string(encoded))
}

func (s *server) health(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"service":      "permission-guide-simulator",
		"capabilities": []string{"clipboard", "notifications", "fullscreen", "orientation"},
		"outcomes":     []string{"granted", "denied", "timeout", "error", "unsupported"},
	})
}

func (s *server) startSimulation(w http.ResponseWriter, r *http.Request) {
	var req simulator.StartRequest
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}
	sim, err := s.store.Start(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_simulation", err.Error())
		return
	}
	logJSON("simulation_started", sim)
	writeJSON(w, http.StatusAccepted, map[string]any{
		"simulation":  sim,
		"pollAfterMs": 250,
	})
}

func (s *server) getSimulation(w http.ResponseWriter, r *http.Request) {
	sim, ok := s.store.Get(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "not_found", "simulation not found")
		return
	}
	if sim.Completed && sim.TimedOut {
		logJSON("simulation_timeout_branches", sim)
	}
	writeJSON(w, http.StatusOK, sim)
}

func (s *server) cancelSimulation(w http.ResponseWriter, r *http.Request) {
	sim, ok := s.store.Cancel(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "not_found", "simulation not found")
		return
	}
	logJSON("simulation_canceled", sim)
	writeJSON(w, http.StatusOK, sim)
}

func (s *server) failureBranches(w http.ResponseWriter, r *http.Request) {
	capability := r.URL.Query().Get("capability")
	if capability == "" {
		capability = "notifications"
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"capability":      capability,
		"failureBranches": simulator.FailureBranches(capability),
	})
}

func (s *server) staticHandler() http.Handler {
	files := http.FileServer(http.Dir(s.staticRoot))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		clean := filepath.Clean(strings.TrimPrefix(r.URL.Path, "/"))
		if clean == "." || strings.HasPrefix(clean, "..") {
			clean = "index.html"
		}
		target := filepath.Join(s.staticRoot, clean)
		if info, err := os.Stat(target); err != nil || info.IsDir() {
			r.URL.Path = "/"
		}
		w.Header().Set("Cache-Control", "no-store")
		files.ServeHTTP(w, r)
	})
}

func withLogging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		next.ServeHTTP(w, r)
		if strings.HasPrefix(r.URL.Path, "/api/") {
			log.Printf("%s %s (%s)", r.Method, r.URL.Path, time.Since(started).Round(time.Millisecond))
		}
	})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]string{"code": code, "message": message},
	})
}

func logJSON(event string, value any) {
	encoded, err := json.Marshal(value)
	if err != nil {
		log.Printf("event=%s marshal_error=%v", event, err)
		return
	}
	log.Printf("event=%s payload=%s", event, encoded)
}
