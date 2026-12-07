// Package server wires the local Go data service: version comparison, old-data
// import, rerun task-number gating, run persistence and static hosting of the
// debugger web UI. All /api routes are restricted to loopback clients.
package server

import (
	_ "embed"
	"encoding/json"
	"io/fs"
	"log"
	"net"
	"net/http"
	"path/filepath"
	"strconv"
	"time"

	"slot-bubble-debugger/internal/store"
	"slot-bubble-debugger/internal/version"
)

//go:embed testdata/old-session-v1.json
var legacyFixture []byte

// Server holds dependencies for the HTTP service.
type Server struct {
	store   *store.Store
	webFS   fs.FS
	addr    string
	started time.Time
}

// New creates a Server. webFS is the embedded web assets root (may be nil in
// tests that only exercise the API).
func New(st *store.Store, webFS fs.FS, addr string) *Server {
	return &Server{store: st, webFS: webFS, addr: addr, started: time.Now().UTC()}
}

// Handler builds the routed HTTP handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/version", s.handleVersion)
	mux.HandleFunc("GET /api/version/compare", s.handleVersionCompareGet)
	mux.HandleFunc("POST /api/version/compare", s.handleVersionComparePost)
	mux.HandleFunc("GET /api/fixtures/old-v1", s.handleFixtureOldV1)

	mux.HandleFunc("POST /api/imports", s.handleImport)
	mux.HandleFunc("GET /api/imports", s.handleListImports)
	mux.HandleFunc("GET /api/imports/{id}", s.handleGetImport)

	mux.HandleFunc("POST /api/tasks", s.handleCreateTask)
	mux.HandleFunc("GET /api/tasks", s.handleListTasks)
	mux.HandleFunc("POST /api/tasks/prepare-rerun", s.handlePrepareRerun)
	mux.HandleFunc("GET /api/tasks/{taskNo}", s.handleGetTask)
	mux.HandleFunc("POST /api/tasks/{taskNo}/runs", s.handleAddRun)

	mux.HandleFunc("POST /api/records/compare", s.handleCompareRecords)
	mux.HandleFunc("GET /api/state", s.handleState)
	mux.HandleFunc("/api/", s.handleAPINotFound)

	if s.webFS != nil {
		fileServer := http.FileServerFS(s.webFS)
		mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/api" {
				s.handleAPINotFound(w, r)
				return
			}
			switch filepath.Ext(r.URL.Path) {
			case ".js", ".mjs":
				w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			case ".css":
				w.Header().Set("Content-Type", "text/css; charset=utf-8")
			case ".svg":
				w.Header().Set("Content-Type", "image/svg+xml")
			case ".json":
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
			}
			fileServer.ServeHTTP(w, r)
		}))
	}

	return s.withMiddleware(mux)
}

func (s *Server) withMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Local-Only", "1")
		if len(r.URL.Path) >= 5 && r.URL.Path[:5] == "/api/" {
			host, _, err := net.SplitHostPort(r.RemoteAddr)
			if err != nil {
				host = r.RemoteAddr
			}
			ip := net.ParseIP(host)
			if ip == nil || !ip.IsLoopback() {
				writeError(w, http.StatusForbidden, "local_only", "数据服务仅允许本机（loopback）访问")
				return
			}
		}
		start := time.Now()
		rw := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rw, r)
		log.Printf("%s %s -> %d (%s)", r.Method, r.URL.RequestURI(), rw.status, time.Since(start).Round(time.Millisecond))
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"error": code, "message": message})
}

func decodeBody(w http.ResponseWriter, r *http.Request, dst any, limit int64) bool {
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, "bad_request", "请求体不是合法 JSON: "+err.Error())
		return false
	}
	return true
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"service":       "slot-bubble-debug-data",
		"localOnly":     true,
		"listenAddr":    s.addr,
		"schemaVersion": version.Current,
		"supported":     version.Supported,
		"startedAt":     s.started,
		"time":          time.Now().UTC(),
	})
}

func (s *Server) handleVersion(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"current":   version.Current,
		"legacy":    version.Legacy,
		"supported": version.Supported,
	})
}

func (s *Server) handleVersionCompareGet(w http.ResponseWriter, r *http.Request) {
	a := r.URL.Query().Get("a")
	b := r.URL.Query().Get("b")
	if a == "" || b == "" {
		writeError(w, http.StatusBadRequest, "missing_params", "需要查询参数 a 与 b，例如 /api/version/compare?a=1&b=2")
		return
	}
	report, err := version.CheckString(a, b)
	if err != nil {
		writeError(w, http.StatusBadRequest, "bad_version", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, report)
}

func (s *Server) handleVersionComparePost(w http.ResponseWriter, r *http.Request) {
	var body struct {
		A any `json:"a"`
		B any `json:"b"`
	}
	if !decodeBody(w, r, &body, 1<<16) {
		return
	}
	report, err := version.CheckString(formatVersion(body.A), formatVersion(body.B))
	if err != nil {
		writeError(w, http.StatusBadRequest, "bad_version", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, report)
}

func formatVersion(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case float64:
		return strconv.Itoa(int(x))
	case int:
		return strconv.Itoa(x)
	case nil:
		return ""
	default:
		return ""
	}
}

func (s *Server) handleFixtureOldV1(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(legacyFixture)
}

func (s *Server) handleAPINotFound(w http.ResponseWriter, r *http.Request) {
	writeError(w, http.StatusNotFound, "not_found", "接口不存在: "+r.URL.Path)
}
