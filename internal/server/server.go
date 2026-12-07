// Package server 实现“布局稳定性回归器”的本地联调 Go 请求处理器：
// 托管 web 演示与 /src 模块，提供场景切换、异步区块片段、
// 并发结果分别下发（NDJSON 流 + 普通 JSON）以及只追加的历史证据 API。
package server

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"layoutregression/internal/evidence"
)

// Config 是服务器配置。
type Config struct {
	Addr    string
	WebDir  string
	SrcDir  string
	DataDir string
}

// Server 聚合依赖并实现 http.Handler。
type Server struct {
	cfg        Config
	mux        *http.ServeMux
	catalog    *CatalogHolder
	dispatcher *Dispatcher
	store      *evidence.Store
}

// New 创建服务器并注册路由。
func New(cfg Config) (*Server, error) {
	if cfg.WebDir == "" {
		cfg.WebDir = "web"
	}
	if cfg.SrcDir == "" {
		cfg.SrcDir = filepath.Join(cfg.WebDir, "..", "src")
	}
	if cfg.DataDir == "" {
		cfg.DataDir = filepath.Join(".data", "evidence")
	}
	store, err := evidence.New(cfg.DataDir)
	if err != nil {
		return nil, err
	}
	s := &Server{
		cfg:     cfg,
		mux:     http.NewServeMux(),
		catalog: NewCatalog(cfg.WebDir),
		store:   store,
	}
	s.dispatcher = NewDispatcher(s.catalog)
	s.routes()
	return s, nil
}

// Handler 返回带日志中间件的处理器。
func (s *Server) Handler() http.Handler { return s.logging(s.mux) }

func (s *Server) routes() {
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/scenarios", s.handleListScenarios)
	s.mux.HandleFunc("GET /api/scenarios/{id}", s.handleGetScenario)
	s.mux.HandleFunc("GET /api/scenarios/{id}/block", s.handleAsyncBlock)
	s.mux.HandleFunc("POST /api/regression/dispatch", s.handleDispatchStream)
	s.mux.HandleFunc("POST /api/regression/run", s.handleDispatchJSON)
	s.mux.HandleFunc("GET /api/evidence", s.handleListEvidence)
	s.mux.HandleFunc("GET /api/evidence/{runId}", s.handleGetEvidence)
	s.mux.HandleFunc("POST /api/scenarios/{id}/clean", s.handleCleanScenario)

	// 前端 ESM 核心模块与静态演示页。
	srcFS := http.FileServer(http.Dir(s.cfg.SrcDir))
	s.mux.Handle("GET /src/", http.StripPrefix("/src/", srcFS))
	webFS := http.FileServer(http.Dir(s.cfg.WebDir))
	s.mux.Handle("GET /", webFS)
}

func (s *Server) logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(sw, r)
		log.Printf("%s %s -> %d (%s)", r.Method, r.URL.RequestURI(), sw.status, time.Since(start).Round(time.Millisecond))
	})
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(code int) {
	w.status = code
	w.ResponseWriter.WriteHeader(code)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
}

func writeAPIError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"error": &APIError{Code: code, Message: message}})
}

// ensureDir 供测试/入口检查数据目录可用性。
func ensureDir(path string) error { return os.MkdirAll(path, 0o755) }
