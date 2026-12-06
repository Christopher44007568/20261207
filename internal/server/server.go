// Package server wires the fluid and stage stores to HTTP handlers.
// Every response carries the API version marker so clients can verify
// they are talking to the expected request-processor revision.
package server

import (
	"encoding/json"
	"net/http"

	"fluidlab/internal/fluid"
	"fluidlab/internal/stage"
)

const versionHeader = "X-FluidLab-API-Version"

// Server holds the isolated stores for both bounded contexts.
type Server struct {
	Fluid *fluid.Store
	Stage *stage.Store
}

// New builds a server with fresh stores.
func New() *Server {
	return &Server{Fluid: fluid.NewStore(), Stage: stage.NewStore()}
}

// Routes registers every API route and serves the web lab.
func (s *Server) Routes(webDir string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/experiments/{id}", s.getConfig)
	mux.HandleFunc("PUT /api/experiments/{id}", s.saveConfig)
	mux.HandleFunc("DELETE /api/experiments/{id}", s.resetConfig)
	mux.HandleFunc("POST /api/experiments/{id}/zoom-checks", s.zoomChecks)

	mux.HandleFunc("GET /api/stage/records", s.listRecords)
	mux.HandleFunc("POST /api/stage/records", s.createRecord)
	mux.HandleFunc("POST /api/stage/records/{id}/remove-source", s.removeSource)
	mux.HandleFunc("POST /api/stage/records/{id}/modify", s.modifyRecord)
	mux.HandleFunc("POST /api/stage/records/{id}/end", s.endRecord)
	mux.HandleFunc("POST /api/stage/batch", s.batchModify)
	mux.HandleFunc("GET /api/stage/conflicts", s.listConflicts)

	mux.Handle("/", http.FileServer(http.Dir(webDir)))
	return s.versioned(mux)
}

// versioned stamps the API version marker on every response.
func (s *Server) versioned(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(versionHeader, fluid.APIVersion)
		next.ServeHTTP(w, r)
	})
}

type envelope struct {
	APIVersion string `json:"apiVersion"`
	Data       any    `json:"data,omitempty"`
	Error      any    `json:"error,omitempty"`
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(envelope{APIVersion: fluid.APIVersion, Data: data})
}

func writeError(w http.ResponseWriter, status int, code, message string, details any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(envelope{
		APIVersion: fluid.APIVersion,
		Error: map[string]any{
			"code":    code,
			"message": message,
			"details": details,
		},
	})
}
