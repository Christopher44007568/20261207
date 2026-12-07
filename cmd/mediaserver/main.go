package main

import (
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"mediatrack/internal/arbitration"
)

const serviceName = "go-local-media-service"

type track struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	URL   string `json:"url"`
}

func listTracks(audioDir string) ([]track, error) {
	entries, err := os.ReadDir(audioDir)
	if err != nil {
		return nil, err
	}
	tracks := make([]track, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		ext := strings.ToLower(filepath.Ext(name))
		if ext != ".wav" && ext != ".mp3" && ext != ".ogg" && ext != ".m4a" {
			continue
		}
		base := strings.TrimSuffix(name, filepath.Ext(name))
		tracks = append(tracks, track{
			ID:    base,
			Title: strings.ReplaceAll(base, "_", " "),
			URL:   "/audio/" + name,
		})
	}
	sort.Slice(tracks, func(i, j int) bool { return tracks[i].ID < tracks[j].ID })
	return tracks, nil
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "listen address")
	webRoot := flag.String("web", "web", "web root directory")
	dataPath := flag.String("data", "data/arbitrations.jsonl", "arbitration journal path")
	flag.Parse()

	store, err := arbitration.NewStore(*dataPath, serviceName)
	if err != nil {
		log.Fatalf("open arbitration store: %v", err)
	}

	audioDir := filepath.Join(*webRoot, "audio")
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{
			"service":      serviceName,
			"status":       "ok",
			"responseTime": time.Now().UTC(),
		})
	})

	mux.HandleFunc("GET /api/tracks", func(w http.ResponseWriter, r *http.Request) {
		tracks, err := listTracks(audioDir)
		if err != nil {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusInternalServerError)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, map[string]any{
			"service":      serviceName,
			"responseTime": time.Now().UTC(),
			"tracks":       tracks,
		})
	})

	(&arbitration.Handler{Store: store}).Register(mux)

	fs := http.FileServer(http.Dir(*webRoot))
	mux.Handle("GET /", fs)

	log.Printf("%s listening on http://%s (web=%s)", serviceName, *addr, *webRoot)
	srv := &http.Server{
		Addr:              *addr,
		Handler:           logRequests(mux),
		ReadHeaderTimeout: 10 * time.Second,
	}
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(v)
}

func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		next.ServeHTTP(w, r)
		log.Printf("%s %s %s", r.Method, r.URL.Path, time.Since(start))
	})
}
