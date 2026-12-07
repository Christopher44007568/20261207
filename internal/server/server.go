// Package server wires the embedded frontend, the atomic theme store and the
// Go mock focus-round service into one HTTP application.
package server

import (
	"encoding/json"
	"log"
	"net/http"
	"time"

	"focusoutline/internal/focusround"
	"focusoutline/internal/theme"
	"focusoutline/web"
)

// Server is the application HTTP handler bundle.
type Server struct {
	mux     *http.ServeMux
	store   *ThemeStore
	rounds  *focusround.Manager
	catalog focusround.Catalog
	started time.Time
}

// New loads the embedded catalog and registers all routes.
func New() (*Server, error) {
	raw, err := web.FS.ReadFile("catalog.json")
	if err != nil {
		return nil, err
	}
	var catalog focusround.Catalog
	if err := json.Unmarshal(raw, &catalog); err != nil {
		return nil, err
	}
	s := &Server{
		mux:     http.NewServeMux(),
		store:   NewThemeStore(theme.Default()),
		rounds:  focusround.NewManager(catalog, focusround.Config{DelayMS: 90}),
		catalog: catalog,
		started: time.Now(),
	}
	s.routes()
	return s, nil
}

// Handler returns the routed, request-logging handler.
func (s *Server) Handler() http.Handler { return logging(s.mux) }

func (s *Server) routes() {
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/targets", s.handleTargets)
	s.mux.HandleFunc("GET /api/theme", s.handleThemeGet)
	s.mux.HandleFunc("POST /api/theme/import", s.handleThemeImport)
	s.mux.HandleFunc("POST /api/theme/publish", s.handleThemePublish)

	s.mux.HandleFunc("GET /api/focus-rounds/config", s.handleRoundConfigGet)
	s.mux.HandleFunc("POST /api/focus-rounds/config", s.handleRoundConfigSet)
	s.mux.HandleFunc("POST /api/focus-rounds", s.handleRoundCreate)
	s.mux.HandleFunc("GET /api/focus-rounds", s.handleRoundList)
	s.mux.HandleFunc("GET /api/focus-rounds/{id}", s.handleRoundGet)
	s.mux.HandleFunc("POST /api/focus-rounds/{id}/ops", s.handleRoundOp)
	s.mux.HandleFunc("POST /api/focus-rounds/{id}/recover", s.handleRoundRecover)
	s.mux.HandleFunc("GET /api/audit/ledger", s.handleLedger)

	s.mux.HandleFunc("GET /normal", s.handleNormalPage)
	s.mux.Handle("GET /", http.FileServerFS(web.FS))
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeAPIError(w http.ResponseWriter, status int, e *focusround.APIError) {
	writeJSON(w, status, map[string]any{"error": e})
}

func decodeBody(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(dst); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error": map[string]string{"code": "BAD_JSON", "message": "请求体不是合法 JSON", "reason": err.Error(), "coordinate": "request/body"},
		})
		return false
	}
	return true
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"service":        "focus-outline-theme-editor",
		"schema":         theme.SchemaVersion,
		"catalogVersion": s.catalog.CatalogVersion,
		"uptimeSeconds":  int(time.Since(s.started).Seconds()),
		"time":           time.Now().UTC().Format(time.RFC3339),
	})
}

func (s *Server) handleTargets(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.catalog)
}

func (s *Server) handleThemeGet(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"theme": s.store.Get()})
}

func (s *Server) handleThemeImport(w http.ResponseWriter, r *http.Request) {
	s.commitTheme(w, r, "导入")
}

func (s *Server) handleThemePublish(w http.ResponseWriter, r *http.Request) {
	s.commitTheme(w, r, "发布")
}

func (s *Server) commitTheme(w http.ResponseWriter, r *http.Request, action string) {
	var candidate theme.Theme
	if !decodeBody(w, r, &candidate) {
		return
	}
	committed, errs := s.store.Commit(&candidate)
	if len(errs) > 0 {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"error": map[string]any{
				"code":       "THEME_VALIDATION_FAILED",
				"message":    action + "主题失败：候选文档未通过校验，旧值已恢复",
				"reason":     errs[0].Message,
				"coordinate": errs[0].Coordinate,
			},
			"fieldErrors": errs,
			"theme":       committed,
			"applied":     false,
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"applied": true,
		"message": action + "成功，主题已原子替换为新版本",
		"theme":   committed,
	})
}

func (s *Server) handleNormalPage(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	data, err := web.FS.ReadFile("normal.html")
	if err != nil {
		http.Error(w, "normal page missing", http.StatusInternalServerError)
		return
	}
	_, _ = w.Write(data)
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		start := time.Now()
		next.ServeHTTP(rec, r)
		log.Printf("%s %s -> %d (%dms)", r.Method, r.URL.Path, rec.status, time.Since(start).Milliseconds())
	})
}
