// Package server 装配键盘数据标注器的 Go 接口桩 HTTP 服务与静态前端。
package server

import (
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"strings"
	"time"

	"keyannot/internal/dataset"
	"keyannot/internal/stub"
)

// APIVersion 是前后端对账用的契约版本标识。
const APIVersion = "keyannot.api.v1"

// Server 持有桩存储与前端资源。
type Server struct {
	stub    *stub.Store
	webFS   fs.FS
	mux     *http.ServeMux
	started time.Time
}

// New 创建 HTTP 服务；webRoot 为已 rooted 到 web 目录的文件系统。
func New(st *stub.Store, webRoot fs.FS) *Server {
	s := &Server{stub: st, webFS: webRoot, started: time.Now()}
	s.mux = http.NewServeMux()
	s.routes()
	return s
}

// Handler 返回带日志中间件的根处理器。
func (s *Server) Handler() http.Handler {
	return logging(s.mux)
}

func (s *Server) routes() {
	s.mux.HandleFunc("GET /api/v1/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/v1/labels", s.handleLabels)
	s.mux.HandleFunc("GET /api/v1/samples", s.handleSamples)
	s.mux.HandleFunc("GET /api/v1/stub/config", s.handleGetConfig)
	s.mux.HandleFunc("POST /api/v1/stub/config", s.handleUpdateConfig)
	s.mux.HandleFunc("POST /api/v1/stub/reset", s.handleReset)
	s.mux.HandleFunc("GET /api/v1/annotations/accepted", s.handleAccepted)
	s.mux.HandleFunc("POST /api/v1/annotations/submit", s.handleSubmit)
	s.mux.HandleFunc("POST /api/v1/annotations/batch", s.handleBatch)
	s.mux.Handle("GET /", s.staticHandler())
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "service": "keyannot-stub", "apiVersion": APIVersion,
		"stub": true, "startedAt": s.started,
	})
}

func (s *Server) handleLabels(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"apiVersion": APIVersion, "labels": dataset.Labels()})
}

func (s *Server) handleSamples(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"apiVersion": APIVersion, "samples": dataset.Samples()})
}

func (s *Server) handleGetConfig(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"apiVersion": APIVersion, "config": s.stub.Config()})
}

func (s *Server) handleUpdateConfig(w http.ResponseWriter, r *http.Request) {
	var cfg stub.Config
	if !decodeJSON(w, r, &cfg) {
		return
	}
	norm, err := s.stub.UpdateConfig(cfg)
	if err != nil {
		writeError(w, http.StatusBadRequest, CodeConfig, err.Error())
		return
	}
	log.Printf("[stub] 故障策略已更新为 mode=%s failIds=%v latency=%dms concurrency=%d",
		norm.Mode, norm.FailIDs, norm.LatencyMS, norm.Concurrency)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "config": norm})
}

func (s *Server) handleReset(w http.ResponseWriter, r *http.Request) {
	s.stub.Reset()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reset": true})
}

func (s *Server) handleAccepted(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"apiVersion": APIVersion, "stub": true, "accepted": s.stub.Accepted(),
	})
}

func (s *Server) handleSubmit(w http.ResponseWriter, r *http.Request) {
	var req stub.SubmitRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.SampleID == "" || req.LabelID == "" {
		writeError(w, http.StatusBadRequest, "INVALID_REQUEST", "sampleId 与 labelId 必填")
		return
	}
	out := s.stub.Process(req)
	// 桩的核心职责就是返回失败响应：失败项使用 502，响应体仍携带逐项结果。
	if out.Status == "failed" {
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"ok": false, "apiVersion": APIVersion, "outcome": out,
			"error": map[string]string{"code": out.Code, "message": out.Message},
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "apiVersion": APIVersion, "outcome": out})
}

func (s *Server) handleBatch(w http.ResponseWriter, r *http.Request) {
	var req stub.BatchRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.RunID == "" {
		req.RunID = "run-" + time.Now().Format("20060102T150405.000000000")
	}
	result := s.stub.ProcessBatch(req)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "apiVersion": APIVersion, "batch": result})
}

func (s *Server) staticHandler() http.Handler {
	fileServer := http.FileServer(http.FS(s.webFS))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" || r.URL.Path == "" {
			// 根路径交给 FileServer 的目录索引，自动返回 index.html。
			fileServer.ServeHTTP(w, r)
			return
		}
		// 静态资源存在则直接提供；缺失（含前端路由）回退 index.html。
		name := strings.TrimPrefix(r.URL.Path, "/")
		if _, err := fs.Stat(s.webFS, name); err != nil {
			http.ServeFileFS(w, r, s.webFS, "index.html")
			return
		}
		fileServer.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"ok": false, "apiVersion": APIVersion,
		"error": map[string]string{"code": code, "message": message},
	})
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	defer r.Body.Close()
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体不是合法 JSON："+err.Error())
		return false
	}
	return true
}

func logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(sw, r)
		if len(r.URL.Path) > 5 && r.URL.Path[:5] == "/api/" {
			log.Printf("%s %s -> %d (%s)", r.Method, r.URL.Path, sw.status, time.Since(start).Round(time.Millisecond))
		}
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

// CodeConfig 是配置错误码。
const CodeConfig = "INVALID_CONFIG"
