package httpapi

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"

	"cachepreview/internal/cachepreview"
)

// Envelope 是所有缓存清理预览接口的统一响应结构。
type Envelope struct {
	OK     bool      `json:"ok"`
	Status string    `json:"status,omitempty"`
	Data   any       `json:"data,omitempty"`
	Error  *APIError `json:"error,omitempty"`
}

// APIError 是稳定的机器可读错误结构。
type APIError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// Server 持有路由与预览管理器。
type Server struct {
	Mux     *http.ServeMux
	manager *cachepreview.Manager
	webDir  string
}

// NewServer 创建 HTTP 服务。webDir 为磁盘静态目录；不存在时使用内嵌界面。
func NewServer(manager *cachepreview.Manager, webDir string) *Server {
	server := &Server{
		Mux:     http.NewServeMux(),
		manager: manager,
		webDir:  webDir,
	}
	server.routes()
	return server
}

func (s *Server) routes() {
	s.Mux.HandleFunc("GET /healthz", s.handleHealth)
	s.Mux.HandleFunc("POST /api/previews", s.handleScan)
	s.Mux.HandleFunc("GET /api/previews/{id}", s.handleGet)
	s.Mux.HandleFunc("PUT /api/previews/{id}/selection", s.handleSelect)
	s.Mux.HandleFunc("POST /api/previews/{id}/stale", s.handleStale)
	s.Mux.HandleFunc("POST /api/previews/{id}/execute", s.handleExecute)
	s.Mux.HandleFunc("POST /api/imports", s.handleImport)
	s.Mux.Handle("GET /", s.staticHandler())
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, Envelope{
		OK:     true,
		Status: "ready",
		Data:   map[string]string{"service": "cache-preview", "schemaVersion": "2"},
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(payload); err != nil {
		log.Printf("write json response: %v", err)
	}
}

func writeDomainError(w http.ResponseWriter, err error) {
	status := http.StatusBadRequest
	code := "bad_request"
	envelope := Envelope{OK: false, Error: &APIError{Code: code, Message: err.Error()}}

	switch {
	case errors.Is(err, cachepreview.ErrUnknownPreview):
		status = http.StatusNotFound
		code = "unknown_preview"
	case errors.Is(err, cachepreview.ErrStale):
		status = http.StatusGone
		code = "stale_preview"
		envelope.Status = string(cachepreview.PreviewStale)
	case errors.Is(err, cachepreview.ErrEntryNotFound):
		status = http.StatusNotFound
		code = "entry_not_found"
	case errors.Is(err, cachepreview.ErrEntryInUse):
		status = http.StatusConflict
		code = "entry_in_use"
	}
	envelope.Error.Code = code
	writeJSON(w, status, envelope)
}

func decodeJSON(r *http.Request, target any) error {
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(target); err != nil {
		return err
	}
	if decoder.More() {
		return errors.New("multiple JSON values")
	}
	return nil
}

func isAPIPath(path string) bool {
	return strings.HasPrefix(path, "/api/") || path == "/api"
}
