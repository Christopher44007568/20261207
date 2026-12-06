// Package server wires the snap stub HTTP API and the embedded editor UI.
package server

import (
	"embed"
	"encoding/json"
	"io/fs"
	"net/http"
	"strconv"

	"snapreader/internal/snap"
)

//go:embed all:web
var webFS embed.FS

// New builds the http.Handler. Tests can call it without touching disk.
func New() (http.Handler, error) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/versions", handleVersions)
	mux.HandleFunc("GET /api/boundaries", handleBoundaries)
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	static, err := fs.Sub(webFS, "web")
	if err != nil {
		return nil, err
	}
	mux.Handle("GET /", http.FileServerFS(static))
	return mux, nil
}

func handleVersions(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"default":  "v2",
		"versions": snap.SupportedVersions(),
		"schemas": map[string]string{
			"v1": snap.SchemaV1,
			"v2": snap.SchemaV2,
		},
	})
}

func handleBoundaries(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	version, err := snap.ParseVersion(q.Get("version"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	cfg := layoutFromQuery(q)
	switch version {
	case "v1":
		resp, err := snap.BuildV1(cfg)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, resp)
	case "v2":
		resp, err := snap.BuildV2(cfg)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, resp)
	}
}

func layoutFromQuery(q map[string][]string) snap.LayoutConfig {
	get := func(key string) int {
		values, ok := q[key]
		if !ok || values[0] == "" {
			return 0
		}
		n, err := strconv.Atoi(values[0])
		if err != nil {
			return 0
		}
		return n
	}
	return snap.LayoutConfig{
		Count:          get("count"),
		ContainerWidth: get("containerWidth"),
		ItemWidth:      get("itemWidth"),
		Gap:            get("gap"),
		ScrollPadding:  get("scrollPadding"),
		ScrollMargin:   get("scrollMargin"),
	}
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]any{
		"error":  message,
		"status": status,
	})
}
