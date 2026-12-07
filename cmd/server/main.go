// Command server 提供可访问环节模块的边界数据 API，并托管前端静态资源。
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"log"
	"net/http"
	"strings"

	"example.com/uid5-0005/internal/accessible"
)

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	webDir := flag.String("web", "web", "static web directory")
	flag.Parse()

	mod := accessible.NewModule()
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/scenarios", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"scenarios": accessible.Scenarios(),
			"current":   mod.Scenario(),
		})
	})

	mux.HandleFunc("POST /api/scenario/{name}", func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("name")
		if err := mod.Switch(name); err != nil {
			status := http.StatusBadRequest
			if errors.Is(err, accessible.ErrUnknownScenario) {
				status = http.StatusNotFound
			}
			writeJSON(w, status, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, mod.Boundary())
	})

	mux.HandleFunc("GET /api/boundary", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, mod.Boundary())
	})

	web := http.Dir(*webDir)
	mux.Handle("GET /", http.FileServer(web))

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			log.Printf("%s %s", r.Method, r.URL.Path)
		}
		mux.ServeHTTP(w, r)
	})

	log.Printf("listening on %s (web dir: %s)", *addr, *webDir)
	log.Fatal(http.ListenAndServe(*addr, handler))
}
