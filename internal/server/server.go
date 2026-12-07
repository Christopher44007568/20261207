package server

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"strings"
	"time"

	"pullrefresh/internal/feed"
)

//go:embed web
var embeddedWeb embed.FS

// Handler wires the ordered feed service to an embeddable static frontend.
func Handler() http.Handler {
	svc := feed.NewService()
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"service": "ordered-feed",
		})
	})

	mux.HandleFunc("GET /api/targets", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"targets": feed.Targets(),
		})
	})

	mux.HandleFunc("GET /api/feed", func(w http.ResponseWriter, r *http.Request) {
		requestID := strings.TrimSpace(r.URL.Query().Get("request_id"))
		target := strings.TrimSpace(r.URL.Query().Get("target"))
		if requestID == "" || target == "" {
			httpError(w, http.StatusBadRequest, "request_id and target are required")
			return
		}
		req := feed.Request{
			ID:        requestID,
			Target:    target,
			Cursor:    strings.TrimSpace(r.URL.Query().Get("cursor")),
			Limit:     queryLimit(r),
			ArrivedAt: time.Now().UTC(),
		}
		result, err := svc.Submit(r.Context(), req)
		if err != nil {
			writeFeedError(w, err)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
		defer cancel()
		select {
		case snapshot, ok := <-result:
			if !ok {
				httpError(w, http.StatusServiceUnavailable, "feed service unavailable")
				return
			}
			writeJSON(w, http.StatusOK, snapshot)
		case <-ctx.Done():
			httpError(w, http.StatusGatewayTimeout, "feed request timed out")
		}
	})

	static, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		panic(err)
	}
	mux.Handle("GET /", withNoCache(http.FileServer(http.FS(static))))

	return withHeaders(mux)
}

// ListenAndServe starts the UI and data service.
func ListenAndServe(addr string) error {
	srv := &http.Server{
		Addr:              addr,
		Handler:           Handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}
	return srv.ListenAndServe()
}

func queryLimit(r *http.Request) int {
	raw := r.URL.Query().Get("limit")
	if raw == "" {
		return 8
	}
	value := 0
	for _, ch := range raw {
		if ch < '0' || ch > '9' {
			return 8
		}
		value = value*10 + int(ch-'0')
	}
	return value
}

func writeFeedError(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	switch {
	case errors.Is(err, feed.ErrMissingPrerequisite):
		status = http.StatusBadRequest
	case errors.Is(err, feed.ErrUnknownTarget):
		status = http.StatusUnprocessableEntity
	case strings.Contains(err.Error(), "closed"), strings.Contains(err.Error(), "full"):
		status = http.StatusServiceUnavailable
	}
	httpError(w, status, err.Error())
}

func httpError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]any{
		"error":   message,
		"request": "rejected",
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func withNoCache(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

func withHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy",
			"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; font-src 'self'")
		next.ServeHTTP(w, r)
	})
}
