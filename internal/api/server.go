package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"time"
)

func NewHandler(webDir string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/accessibility/sort-results", handleSortResults)
	mux.HandleFunc("/api/accessible-sort-results", handleSortResults)
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_, _ = w.Write([]byte(`{"ok":true}`))
	})
	mux.Handle("/", http.FileServer(http.Dir(filepath.Clean(webDir))))
	return requestLogRecovery(mux)
}

func handleSortResults(w http.ResponseWriter, r *http.Request) {
	if !methodAllowed(r) {
		w.Header().Set("Allow", "GET, HEAD")
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "only GET and HEAD are supported")
		return
	}

	started := time.Now()
	options, err := parseQuery(r.URL.Query())
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_query", err.Error())
		return
	}
	if options.Delay > 0 {
		timer := time.NewTimer(options.Delay)
		defer timer.Stop()
		select {
		case <-timer.C:
		case <-r.Context().Done():
			return
		}
	}

	response := buildResponse(options)
	response.ResponseTime = elapsedMilliseconds(started)
	body, err := json.Marshal(response)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "encode_failed", "could not encode sample result")
		return
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Sample-Token", response.SampleToken)
	w.Header().Set("X-Response-Time-Ms", strconv.FormatFloat(response.ResponseTime, 'f', 3, 64))
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(append(body, '\n'))
}

func elapsedMilliseconds(start time.Time) float64 {
	return float64(time.Since(start).Microseconds()) / 1000
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"ok":      false,
		"code":    code,
		"message": message,
	})
}

func requestLogRecovery(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if recovered := recover(); recovered != nil {
				writeError(w, http.StatusInternalServerError, "internal_error", fmt.Sprintf("%v", recovered))
			}
		}()
		next.ServeHTTP(w, r)
	})
}
