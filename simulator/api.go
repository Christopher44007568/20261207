package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

// Server 组合存储与事件中心，提供本地联调 API。
type Server struct {
	store *Store
	hub   *Hub
}

func NewServer(store *Store, hub *Hub) *Server {
	return &Server{store: store, hub: hub}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// handlePreferences GET 返回全量偏好（版本 + 字段级时间/来源 + 历史只读标记）。
func (s *Server) handlePreferences(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	version, fields, readOnly := s.store.Snapshot()
	writeJSON(w, http.StatusOK, map[string]any{
		"version":         version,
		"fields":          fields,
		"historyReadOnly": readOnly,
	})
}

type fieldUpdateRequest struct {
	Value       any    `json:"value"`
	Source      string `json:"source"`
	SourceKnown *bool  `json:"sourceKnown"`
	UpdatedAt   int64  `json:"updatedAt"`
	Note        string `json:"note"`
}

// handleField PUT /api/preferences/fields/{name} 写入单字段并广播新版本。
func (s *Server) handleField(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	field := strings.TrimPrefix(r.URL.Path, "/api/preferences/fields/")
	if field == "" || strings.Contains(field, "/") {
		http.Error(w, "invalid field", http.StatusBadRequest)
		return
	}
	var req fieldUpdateRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "bad json: "+err.Error(), http.StatusBadRequest)
		return
	}
	known := true
	if req.SourceKnown != nil {
		known = *req.SourceKnown
	}
	if req.Source == "" {
		known = false // 无来源视为来源不明确
	}
	updatedAt := req.UpdatedAt
	if updatedAt == 0 {
		updatedAt = time.Now().UnixMilli()
	}
	version, readOnly := s.store.ApplyField(field, FieldValue{
		Value:       req.Value,
		UpdatedAt:   updatedAt,
		Source:      req.Source,
		SourceKnown: known,
	}, req.Note)
	s.hub.Broadcast(Event{Type: "version", Version: version, Field: field})
	writeJSON(w, http.StatusOK, map[string]any{
		"version":         version,
		"historyReadOnly": readOnly,
	})
}

// handleHistory GET 返回历史（只读快照或进行中的流水）。
func (s *Server) handleHistory(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	_, _, readOnly := s.store.Snapshot()
	writeJSON(w, http.StatusOK, map[string]any{
		"readOnly": readOnly,
		"entries":  s.store.History(),
	})
}

// handleSeal POST /api/conflicts/complete 在冲突协调完成后封存历史为只读。
func (s *Server) handleSeal(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	s.store.SealHistory()
	version, _, _ := s.store.Snapshot()
	s.hub.Broadcast(Event{Type: "sealed", Version: version})
	writeJSON(w, http.StatusOK, map[string]any{
		"historyReadOnly": true,
		"version":         version,
	})
}
