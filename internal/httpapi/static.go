package httpapi

import (
	"io/fs"
	"net/http"
	"os"
	"path/filepath"

	webassets "cachepreview/web"
)

func (s *Server) staticHandler() http.Handler {
	if s.webDir != "" {
		if info, err := os.Stat(filepath.Join(s.webDir, "index.html")); err == nil && !info.IsDir() {
			return http.FileServer(http.Dir(s.webDir))
		}
	}

	embedded, err := fs.Sub(webassets.FS, ".")
	if err != nil {
		return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			writeJSON(w, http.StatusInternalServerError, Envelope{
				OK:    false,
				Error: &APIError{Code: "web_assets_missing", Message: err.Error()},
			})
		})
	}
	fileServer := http.FileServer(http.FS(embedded))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isAPIPath(r.URL.Path) {
			writeJSON(w, http.StatusNotFound, Envelope{
				OK:    false,
				Error: &APIError{Code: "not_found", Message: "api route not found"},
			})
			return
		}
		fileServer.ServeHTTP(w, r)
	})
}
