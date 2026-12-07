package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

var errNotFound = errors.New("object not found")

type apiServer struct {
	store *pairStore
}

type sampleRequest struct {
	Draft string `json:"draft"`
}

type sampleResponse struct {
	RequestID      string `json:"requestId"`
	LatencyMs      int    `json:"latencyMs"`
	Message        string `json:"message"`
	DraftUntouched bool   `json:"draftUntouched"`
}

type draftRequest struct {
	Draft string `json:"draft"`
}

type runRequest struct {
	Draft string `json:"draft"`
}

type retryRequest struct {
	TaskID          string  `json:"taskId"`
	ExpectedVersion int     `json:"expectedVersion"`
	Draft           *string `json:"draft"`
}

type concurrentRequest struct {
	Summary string `json:"summary"`
}

func registerAPI(mux *http.ServeMux, store *pairStore) {
	server := &apiServer{store: store}
	mux.HandleFunc("GET /api/health", server.health)
	mux.HandleFunc("POST /api/dialogs/sample", server.sample)
	mux.HandleFunc("POST /api/sample", server.sample)
	mux.HandleFunc("GET /api/pairs", server.listPairs)
	mux.HandleFunc("GET /api/pairs/{id}", server.getPair)
	mux.HandleFunc("PUT /api/pairs/{id}/draft", server.saveDraft)
	mux.HandleFunc("POST /api/pairs/{id}/run", server.runPair)
	mux.HandleFunc("POST /api/pairs/{id}/retry", server.retryPair)
	mux.HandleFunc("POST /api/pairs/{id}/concurrent", server.concurrentPair)
}

func (s *apiServer) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{
		"status":  "ok",
		"service": "complex-dialog-focus-stack",
	})
}

func (s *apiServer) sample(w http.ResponseWriter, r *http.Request) {
	var request sampleRequest
	if r.Body != nil {
		_ = decodeJSON(r, &request)
	}
	const delay = 850 * time.Millisecond
	time.Sleep(delay)
	writeJSON(w, http.StatusOK, sampleResponse{
		RequestID:      fmt.Sprintf("sample-%d", time.Now().UnixMilli()),
		LatencyMs:      int(delay / time.Millisecond),
		Message:        "Go 样例接口已完成延迟响应；该请求只读，不会覆盖页面中的现有草稿。",
		DraftUntouched: true,
	})
}

func (s *apiServer) listPairs(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"objects": s.store.list(),
		"history": "read-only",
	})
}

func (s *apiServer) getPair(w http.ResponseWriter, r *http.Request) {
	object, ok := s.store.get(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "未找到该复杂对环节对象")
		return
	}
	writeJSON(w, http.StatusOK, object)
}

func (s *apiServer) saveDraft(w http.ResponseWriter, r *http.Request) {
	var request draftRequest
	if err := decodeJSON(r, &request); err != nil {
		writeError(w, http.StatusBadRequest, "草稿内容格式无效")
		return
	}
	object, err := s.store.saveDraft(r.PathValue("id"), request.Draft)
	if err != nil {
		writeError(w, http.StatusNotFound, "未找到该复杂对环节对象")
		return
	}
	writeJSON(w, http.StatusOK, object)
}

func (s *apiServer) runPair(w http.ResponseWriter, r *http.Request) {
	var request runRequest
	if err := decodeJSON(r, &request); err != nil {
		writeError(w, http.StatusBadRequest, "任务内容格式无效")
		return
	}
	object, created, err := s.store.run(r.PathValue("id"), request.Draft)
	if err != nil {
		writeError(w, http.StatusNotFound, "未找到该复杂对环节对象")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"object": object,
		"task":   created,
	})
}

func (s *apiServer) retryPair(w http.ResponseWriter, r *http.Request) {
	var request retryRequest
	if err := decodeJSON(r, &request); err != nil {
		writeError(w, http.StatusBadRequest, "重试参数格式无效")
		return
	}
	object, created, err := s.store.retry(
		r.PathValue("id"),
		request.TaskID,
		request.ExpectedVersion,
		request.Draft,
	)
	if err != nil {
		writeError(w, http.StatusNotFound, "未找到该复杂对环节对象")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"object":      object,
		"task":        created,
		"versioned":   true,
		"newTask":     created.ID,
		"boundTo":     created.Version,
		"reason":      "重试不会复用旧任务，始终为当前版本创建新任务",
		"historyMode": "read-only",
	})
}

func (s *apiServer) concurrentPair(w http.ResponseWriter, r *http.Request) {
	var request concurrentRequest
	if err := decodeJSON(r, &request); err != nil {
		writeError(w, http.StatusBadRequest, "并发修改参数格式无效")
		return
	}
	object, err := s.store.concurrentChange(r.PathValue("id"), request.Summary)
	if err != nil {
		writeError(w, http.StatusNotFound, "未找到该复杂对环节对象")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"object":          object,
		"historyReadOnly": true,
		"currentTaskKept": object.CurrentTask != nil,
		"message":         "并发修改已写入只读历史，当前操作继续执行。",
	})
}

func decodeJSON(r *http.Request, target any) error {
	decoder := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil && !errors.Is(err, io.EOF) {
		return err
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{
		"error":   strings.TrimSpace(message),
		"status":  http.StatusText(status),
		"request": "complex-dialog-focus-stack",
	})
}
