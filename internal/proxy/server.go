package proxy

import (
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Server 聚合本地联调所需的全部处理器与共享状态。
type Server struct {
	cfg Config

	mu       sync.Mutex
	attempts map[string]int // 请求身份 -> 已尝试次数，支撑 flaky 模拟
}

func NewServer(cfg Config) *Server {
	return &Server{cfg: cfg, attempts: make(map[string]int)}
}

// Handler 返回带版本戳中间件的根处理器。
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/version", s.handleVersion)
	mux.HandleFunc("/healthz", s.handleHealth)
	mux.HandleFunc("/mock/", s.handleMock)
	mux.HandleFunc("/proxy", s.handleProxy)
	if s.cfg.StaticDir != "" {
		mux.Handle("/", http.FileServer(http.Dir(s.cfg.StaticDir)))
	}
	return s.stampVersion(mux)
}

// stampVersion 为每个响应写入代理版本与请求 ID，页面据此比较响应版本。
func (s *Server) stampVersion(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestID := newRequestID()
		w.Header().Set(HeaderProxyVersion, Version)
		w.Header().Set(HeaderResponseVersion, Version+"#"+requestID)
		w.Header().Set(HeaderRequestID, requestID)
		next.ServeHTTP(w, r)
	})
}

func newRequestID() string {
	var raw [8]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return time.Now().Format("20060102T150405.000000")
	}
	return hex.EncodeToString(raw[:])
}

func (s *Server) handleVersion(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write([]byte(`{"version":"` + Version + `"}`))
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("ok"))
}

// handleMock 从 MockDir 提供文件，并支持失败注入：
//   - ?fail=500 强制失败
//   - ?flaky=key 同一 key 前 FlakyFirstN 次请求失败，之后成功（验证重试去重）
//   - ?delay=1200ms 附加延迟
func (s *Server) handleMock(w http.ResponseWriter, r *http.Request) {
	if s.simulateDelay(w, r) {
		return
	}
	if code, ok := forcedFailure(r); ok {
		http.Error(w, "injected failure", code)
		return
	}
	if key := r.URL.Query().Get("flaky"); key != "" && s.shouldFlakyFail(key) {
		http.Error(w, "flaky attempt, retry expected", http.StatusInternalServerError)
		return
	}

	relative := strings.TrimPrefix(r.URL.Path, "/mock/")
	if strings.Contains(relative, "..") {
		http.NotFound(w, r)
		return
	}
	clean := filepath.Clean("/" + relative) // 阻止路径穿越
	full := filepath.Join(s.cfg.MockDir, clean)
	if info, err := os.Stat(full); err != nil || info.IsDir() {
		http.NotFound(w, r)
		return
	}
	http.ServeFile(w, r, full)
}

func (s *Server) shouldFlakyFail(key string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.attempts[key] += 1
	return s.attempts[key] <= s.cfg.FlakyFirstN
}

func forcedFailure(r *http.Request) (int, bool) {
	raw := r.URL.Query().Get("fail")
	if raw == "" {
		return 0, false
	}
	switch raw {
	case "404":
		return http.StatusNotFound, true
	case "429":
		return http.StatusTooManyRequests, true
	case "500":
		return http.StatusInternalServerError, true
	case "503":
		return http.StatusServiceUnavailable, true
	default:
		return http.StatusInternalServerError, true
	}
}
