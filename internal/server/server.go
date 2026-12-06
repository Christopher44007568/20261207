package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"multipanel/internal/paneldata"
)

type requestIDKey struct{}

type Server struct {
	Layout   *paneldata.LayoutStore
	Sessions *paneldata.SessionStore
	WebDir   string
	newID    func() string
}

type Envelope struct {
	RequestID  string           `json:"requestId"`
	APIVersion string           `json:"apiVersion"`
	Scope      *paneldata.Scope `json:"scope,omitempty"`
	Data       any              `json:"data,omitempty"`
	Error      *APIError        `json:"error,omitempty"`
}

type APIError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Details any    `json:"details,omitempty"`
}

type ScopeRequest struct {
	RequestID        string                   `json:"requestId,omitempty"`
	Scope            paneldata.Scope          `json:"scope"`
	Filter           string                   `json:"filter,omitempty"`
	ExpectedRevision int64                    `json:"expectedRevision"`
	Layout           paneldata.LayoutDocument `json:"layout,omitempty"`
}

type BootstrapData struct {
	ProfileKey string                   `json:"profileKey"`
	Revision   int64                    `json:"revision"`
	Persisted  bool                     `json:"persisted"`
	Filter     string                   `json:"filter"`
	Layout     paneldata.LayoutDocument `json:"layout"`
	Panels     []PanelDescriptor        `json:"panels"`
	Items      []WorkspaceItem          `json:"items"`
}

type PanelDescriptor struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Shortcut string `json:"shortcut"`
}

type WorkspaceItem struct {
	ID      string `json:"id"`
	Panel   string `json:"panel"`
	Title   string `json:"title"`
	Status  string `json:"status"`
	Updated string `json:"updated"`
}

type FailRequest struct {
	AttemptID string `json:"attemptId"`
	Step      string `json:"step"`
}

type IngestRequest struct {
	AttemptID string `json:"attemptId"`
	DataID    string `json:"dataId"`
	Value     string `json:"value"`
}

func New(webDir string) *Server {
	return &Server{
		Layout: paneldata.NewLayoutStore(), Sessions: paneldata.NewSessionStore(),
		WebDir: webDir, newID: randomRequestID,
	}
}

func randomRequestID() string {
	var raw [10]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "req-fallback"
	}
	return "req-" + hex.EncodeToString(raw[:])
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/bootstrap", s.handleBootstrap)
	mux.HandleFunc("PUT /api/layouts", s.handleSaveLayout)
	mux.HandleFunc("POST /api/sessions", s.handleOpenSession)
	mux.HandleFunc("GET /api/sessions/{id}", s.handleGetSession)
	mux.HandleFunc("POST /api/sessions/{id}/fail", s.handleFailSession)
	mux.HandleFunc("POST /api/sessions/{id}/reopen", s.handleReopenSession)
	mux.HandleFunc("POST /api/sessions/{id}/ingest", s.handleIngest)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, Envelope{
			RequestID: requestID(r), APIVersion: paneldata.APIVersion,
			Data: map[string]bool{"ok": true},
		})
	})
	mux.Handle("/", s.staticHandler())
	return s.withRequestID(mux)
}

func (s *Server) withRequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := s.newID()
		w.Header().Set("X-Request-ID", id)
		w.Header().Set("X-Workspace-API-Version", paneldata.APIVersion)
		ctx := context.WithValue(r.Context(), requestIDKey{}, id)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func requestID(r *http.Request) string {
	id, _ := r.Context().Value(requestIDKey{}).(string)
	return id
}

func (s *Server) handleBootstrap(w http.ResponseWriter, r *http.Request) {
	scope, err := scopeFromQuery(r)
	if err != nil {
		s.writeError(w, r, http.StatusBadRequest, "INVALID_SCOPE", err.Error(), nil)
		return
	}
	filter := normalizeFilter(r.URL.Query().Get("filter"))
	record := s.Layout.Get(scope, filter)
	record.Layout.Filter = filter
	items := filteredItems(filter)
	writeJSON(w, http.StatusOK, Envelope{
		RequestID: requestID(r), APIVersion: paneldata.APIVersion, Scope: &scope,
		Data: BootstrapData{
			ProfileKey: record.ProfileKey, Revision: record.Revision,
			Persisted: record.Persisted, Filter: filter, Layout: record.Layout,
			Panels: panelDescriptors(), Items: items,
		},
	})
}

func (s *Server) handleSaveLayout(w http.ResponseWriter, r *http.Request) {
	var request ScopeRequest
	if err := decodeJSON(r, &request); err != nil {
		s.writeError(w, r, http.StatusBadRequest, "INVALID_JSON", err.Error(), nil)
		return
	}
	if err := request.Scope.Validate(); err != nil {
		s.writeError(w, r, http.StatusBadRequest, "INVALID_SCOPE", err.Error(), nil)
		return
	}
	record, err := s.Layout.Save(request.Scope, request.ExpectedRevision, request.Layout)
	if err != nil {
		var conflict *paneldata.ConflictError
		if errors.As(err, &conflict) {
			s.writeError(w, r, http.StatusConflict, "LAYOUT_REVISION_CONFLICT",
				"布局已被另一个操作更新；请选择服务器版本或将当前草稿作为新版本提交。",
				conflict, request.Scope)
			return
		}
		if errors.Is(err, paneldata.ErrInvalidScope) {
			s.writeError(w, r, http.StatusUnprocessableEntity, "INVALID_LAYOUT", err.Error(), nil, request.Scope)
			return
		}
		s.writeError(w, r, http.StatusInternalServerError, "SAVE_FAILED", err.Error(), nil, request.Scope)
		return
	}
	writeJSON(w, http.StatusOK, Envelope{
		RequestID: requestID(r), APIVersion: paneldata.APIVersion, Scope: &record.Scope,
		Data: record,
	})
}

func (s *Server) handleOpenSession(w http.ResponseWriter, r *http.Request) {
	var input paneldata.OpenSessionInput
	if err := decodeJSON(r, &input); err != nil {
		s.writeError(w, r, http.StatusBadRequest, "INVALID_JSON", err.Error(), nil)
		return
	}
	record, err := s.Sessions.Open(input)
	if err != nil {
		s.writeError(w, r, http.StatusBadRequest, "INVALID_SESSION", err.Error(), nil, input.Scope)
		return
	}
	writeJSON(w, http.StatusCreated, Envelope{
		RequestID: requestID(r), APIVersion: paneldata.APIVersion, Scope: &record.Scope,
		Data: record,
	})
}

func (s *Server) handleGetSession(w http.ResponseWriter, r *http.Request) {
	record, err := s.Sessions.Get(r.PathValue("id"))
	if err != nil {
		s.writeError(w, r, http.StatusNotFound, "SESSION_NOT_FOUND", err.Error(), nil)
		return
	}
	writeJSON(w, http.StatusOK, Envelope{
		RequestID: requestID(r), APIVersion: paneldata.APIVersion, Scope: &record.Scope,
		Data: record,
	})
}

func (s *Server) handleFailSession(w http.ResponseWriter, r *http.Request) {
	var input FailRequest
	if err := decodeJSON(r, &input); err != nil {
		s.writeError(w, r, http.StatusBadRequest, "INVALID_JSON", err.Error(), nil)
		return
	}
	record, err := s.Sessions.Fail(r.PathValue("id"), input.AttemptID, input.Step)
	if err != nil {
		status := http.StatusConflict
		if errors.Is(err, paneldata.ErrSessionMissing) {
			status = http.StatusNotFound
		}
		s.writeError(w, r, status, "ATTEMPT_NOT_CURRENT", err.Error(), nil)
		return
	}
	writeJSON(w, http.StatusOK, Envelope{
		RequestID: requestID(r), APIVersion: paneldata.APIVersion, Scope: &record.Scope,
		Data: record,
	})
}

func (s *Server) handleReopenSession(w http.ResponseWriter, r *http.Request) {
	record, err := s.Sessions.Reopen(r.PathValue("id"))
	if err != nil {
		s.writeError(w, r, http.StatusNotFound, "SESSION_NOT_FOUND", err.Error(), nil)
		return
	}
	writeJSON(w, http.StatusOK, Envelope{
		RequestID: requestID(r), APIVersion: paneldata.APIVersion, Scope: &record.Scope,
		Data: record,
	})
}

func (s *Server) handleIngest(w http.ResponseWriter, r *http.Request) {
	var input IngestRequest
	if err := decodeJSON(r, &input); err != nil {
		s.writeError(w, r, http.StatusBadRequest, "INVALID_JSON", err.Error(), nil)
		return
	}
	record, err := s.Sessions.Ingest(r.PathValue("id"), paneldata.IngestInput{
		AttemptID: input.AttemptID, DataID: input.DataID, Value: input.Value,
	})
	if err != nil {
		s.writeError(w, r, http.StatusNotFound, "SESSION_NOT_FOUND", err.Error(), nil)
		return
	}
	writeJSON(w, http.StatusOK, Envelope{
		RequestID: requestID(r), APIVersion: paneldata.APIVersion,
		Scope: &record.Session.Scope, Data: record,
	})
}

func (s *Server) writeError(w http.ResponseWriter, r *http.Request, status int, code, message string, details any, scopes ...paneldata.Scope) {
	envelope := Envelope{
		RequestID: requestID(r), APIVersion: paneldata.APIVersion,
		Error: &APIError{Code: code, Message: message, Details: details},
	}
	if len(scopes) > 0 {
		envelope.Scope = &scopes[0]
	}
	writeJSON(w, status, envelope)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Printf("encode response: %v", err)
	}
}

func decodeJSON(r *http.Request, target any) error {
	defer r.Body.Close()
	decoder := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return fmt.Errorf("decode JSON: %w", err)
	}
	if decoder.Decode(&struct{}{}) != io.EOF {
		return errors.New("request body must contain one JSON object")
	}
	return nil
}

func scopeFromQuery(r *http.Request) (paneldata.Scope, error) {
	query := r.URL.Query()
	scope := paneldata.Scope{
		Device: query.Get("device"), TaskMode: query.Get("taskMode"),
		Breakpoint: query.Get("breakpoint"),
	}
	if scope.Device == "" {
		scope.Device = "desktop"
	}
	if scope.TaskMode == "" {
		scope.TaskMode = "authoring"
	}
	if scope.Breakpoint == "" {
		scope.Breakpoint = "wide"
	}
	return scope, scope.Validate()
}

func normalizeFilter(filter string) string {
	switch strings.ToLower(strings.TrimSpace(filter)) {
	case "errors", "pending":
		return strings.ToLower(strings.TrimSpace(filter))
	default:
		return "all"
	}
}

func panelDescriptors() []PanelDescriptor {
	return []PanelDescriptor{
		{ID: "sources", Title: "来源面板", Shortcut: "⌘1"},
		{ID: "outline", Title: "大纲面板", Shortcut: "⌘2"},
		{ID: "canvas", Title: "画布面板", Shortcut: "⌘3"},
		{ID: "inspector", Title: "检查器", Shortcut: "⌘4"},
		{ID: "activity", Title: "活动面板", Shortcut: "⌘5"},
	}
}

func filteredItems(filter string) []WorkspaceItem {
	items := []WorkspaceItem{
		{ID: "item-1", Panel: "outline", Title: "建立多面板工作区", Status: "ready", Updated: "09:14"},
		{ID: "item-2", Panel: "canvas", Title: "恢复断点尺寸与滚动", Status: "pending", Updated: "09:18"},
		{ID: "item-3", Panel: "inspector", Title: "检测布局并发冲突", Status: "error", Updated: "09:21"},
		{ID: "item-4", Panel: "activity", Title: "丢弃旧尝试的迟到数据", Status: "pending", Updated: "09:23"},
		{ID: "item-5", Panel: "sources", Title: "刷新后恢复焦点", Status: "ready", Updated: "09:25"},
	}
	if filter == "all" {
		return items
	}
	out := make([]WorkspaceItem, 0, len(items))
	for _, item := range items {
		if item.Status == filter {
			out = append(out, item)
		}
	}
	return out
}

func (s *Server) staticHandler() http.Handler {
	if s.WebDir == "" {
		return http.NotFoundHandler()
	}
	index := filepath.Join(s.WebDir, "index.html")
	files := http.FileServer(http.Dir(s.WebDir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			http.ServeFile(w, r, index)
			return
		}
		if _, err := os.Stat(filepath.Join(s.WebDir, filepath.Clean(r.URL.Path))); err != nil {
			http.NotFound(w, r)
			return
		}
		files.ServeHTTP(w, r)
	})
}
