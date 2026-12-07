package server

import (
	"embed"
	"encoding/json"
	"io/fs"
	"net/http"

	"dsdswitch/internal/content"
)

//go:embed templates/*.html
var templateFS embed.FS

// New builds the HTTP handler. webFS is the embedded static asset tree.
func New(service *content.Service, webFS fs.FS) (http.Handler, error) {
	mux := http.NewServeMux()

	fileServer := http.FileServer(http.FS(webFS))
	mux.Handle("GET /", fileServer)

	mux.HandleFunc("GET /api/content", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, service.JSONPayload(r))
	})

	mux.HandleFunc("GET /api/content/declarative", func(w http.ResponseWriter, r *http.Request) {
		payload := service.DeclarativePayload(r)
		raw, err := json.Marshal(payload)
		if err != nil {
			http.Error(w, "payload encode failed", http.StatusInternalServerError)
			return
		}
		renderDeclarative(w, string(raw), payload.Identity)
	})

	return logging(mux), nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
