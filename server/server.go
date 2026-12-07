// Package server exposes the read-only sample API.
//
// The service is deliberately stateless: it serves animation phases and
// checkpoint samples for reproducing interruption paths and refuses every
// attempt to store user animation drafts.
package server

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/example/phasecoordinator/samples"
)

// NewHandler builds the sample API mux. The same mux also serves the static
// web demo from webDir and coordinator modules from rootDir when non-empty.
func NewHandler(webDir, rootDir string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/samples", listSamples)
	mux.HandleFunc("GET /api/samples/{id}", getSample)

	// Draft storage is intentionally unsupported: the Go side never persists
	// user animation drafts.
	mux.HandleFunc("POST /api/drafts", draftRejected)
	mux.HandleFunc("POST /api/drafts/{id}", draftRejected)
	mux.HandleFunc("PUT /api/drafts/{id}", draftRejected)
	mux.HandleFunc("PATCH /api/drafts/{id}", draftRejected)
	mux.HandleFunc("DELETE /api/drafts/{id}", draftRejected)

	if webDir != "" {
		fileServer := http.FileServer(http.Dir(webDir))
		mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
			// The demo page imports coordinator modules from /src while its own
			// assets live under /web. Serve both roots from one mux.
			if rootDir != "" && strings.HasPrefix(r.URL.Path, "/src/") {
				http.StripPrefix("/", http.FileServer(http.Dir(rootDir))).ServeHTTP(w, r)
				return
			}
			fileServer.ServeHTTP(w, r)
		})
	}
	return withCORS(mux)
}

func listSamples(w http.ResponseWriter, _ *http.Request) {
	all := append(samples.All(), samples.Extra()...)
	writeJSON(w, http.StatusOK, all)
}

func getSample(w http.ResponseWriter, r *http.Request) {
	sample, ok := samples.ByID(r.PathValue("id"))
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{
			"error": "sample not found",
		})
		return
	}
	writeJSON(w, http.StatusOK, sample)
}

func draftRejected(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusNotImplemented, map[string]string{
		"error": "draft storage is not supported; samples are read-only",
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}
