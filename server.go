package main

import (
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// failureResponse is the deterministic envelope the local service returns for
// every audit verification attempt. The page must treat it as a failed step
// without ever merging it into the passing records.
type failureResponse struct {
	OK      bool              `json:"ok"`
	Status  string            `json:"status"`
	Code    string            `json:"code"`
	Message string            `json:"message"`
	Source  string            `json:"source"`
	Meta    map[string]string `json:"meta,omitempty"`
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

// verifyHandler always fails on purpose: the local Go service is the provider
// of failure responses for the DOM change auditor.
func verifyHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, failureResponse{
			OK: false, Status: "error", Code: "method_not_allowed",
			Message: "only POST is accepted by /api/audit/verify", Source: "go-local-service",
		})
		return
	}

	var body map[string]any
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, failureResponse{
			OK: false, Status: "error", Code: "malformed_json",
			Message: "request body must be a JSON object: " + err.Error(),
			Source:  "go-local-service",
		})
		return
	}

	runID, _ := body["runId"].(string)
	stepID, _ := body["stepId"].(string)
	writeJSON(w, http.StatusInternalServerError, failureResponse{
		OK: false, Status: "failed", Code: "audit_verify_failed",
		Message: "local audit verification endpoint always rejects this step",
		Source:  "go-local-service",
		Meta: map[string]string{
			"runId":  runID,
			"stepId": stepID,
		},
	})
}

func healthHandler(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":     true,
		"status": "up",
		"source": "go-local-service",
	})
}

// staticSPA serves files from webDir. Missing paths fall back to index.html
// so the auditor page can be opened under any route.
func staticSPA(webDir string) http.Handler {
	fileServer := http.FileServer(http.Dir(webDir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		clean := filepath.Clean(strings.TrimPrefix(r.URL.Path, "/"))
		if clean != "." && clean != ".." {
			full := filepath.Join(webDir, clean)
			if info, err := os.Stat(full); err == nil && !info.IsDir() {
				fileServer.ServeHTTP(w, r)
				return
			}
		}
		r.URL.Path = "/"
		fileServer.ServeHTTP(w, r)
	})
}

func routes(webDir string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/health", healthHandler)
	mux.HandleFunc("/api/audit/verify", verifyHandler)
	mux.Handle("/", staticSPA(webDir))
	return loggingMiddleware(mux)
}

func loggingMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		log.Printf("%s %s", r.Method, r.URL.Path)
		next.ServeHTTP(w, r)
	})
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "listen address")
	webDir := flag.String("web", "web", "directory containing the auditor page")
	flag.Parse()

	if _, err := os.Stat(filepath.Join(*webDir, "index.html")); err != nil {
		log.Fatalf("auditor page missing in %q: %v", *webDir, err)
	}

	log.Printf("DOM audit service listening on http://%s (web dir: %s)", *addr, *webDir)
	if err := http.ListenAndServe(*addr, routes(*webDir)); err != nil {
		log.Fatal(err)
	}
}
