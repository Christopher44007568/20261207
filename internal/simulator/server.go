package simulator

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
)

type apiError struct {
	Status string `json:"status"`
	Reason string `json:"reason"`
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

// Handler 挂载模拟器的全部 HTTP 路由，staticDir 为空时仅提供 API。
func (s *Simulator) Handler(staticDir string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/scenarios", s.handleScenarios)
	mux.HandleFunc("POST /api/session", s.handleStart)
	mux.HandleFunc("DELETE /api/session/{id}", s.handleEnd)
	mux.HandleFunc("GET /api/sample/{id}", s.handleSample)
	mux.HandleFunc("GET /api/flush/{id}", s.handleFlush)
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	if staticDir != "" {
		mux.Handle("/", http.FileServer(http.Dir(staticDir)))
	}
	return mux
}

func (s *Simulator) handleScenarios(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":    "ok",
		"scenarios": Scenarios(),
		"phases":    PhaseNames(),
		"budgetMs":  frameBudgetMs,
	})
}

func (s *Simulator) handleStart(w http.ResponseWriter, r *http.Request) {
	scenario := strings.TrimSpace(r.URL.Query().Get("scenario"))
	resp, err := s.StartSession(scenario)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, apiError{Status: "error", Reason: err.Error()})
		return
	}
	writeJSON(w, http.StatusCreated, resp)
}

func (s *Simulator) handleEnd(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.EndSession(id); err != nil {
		writeJSON(w, http.StatusNotFound, apiError{Status: "error", Reason: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ended", "sessionId": id})
}

func (s *Simulator) handleSample(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	resp, err := s.NextSample(id)
	if err != nil {
		// 失败过程必须显式返回 error 状态，不能伪装成完整采样结果。
		if errors.Is(err, ErrUnknownSession) {
			writeJSON(w, http.StatusNotFound, apiError{Status: "error", Reason: err.Error()})
			return
		}
		writeJSON(w, http.StatusInternalServerError, apiError{Status: "error", Reason: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// handleFlush 模拟一个始终失败的收尾接口，用于验证前端在恢复/清理流程中
// 必须处理临时句柄，且不会把失败上报伪装成成功结果。
func (s *Simulator) handleFlush(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	writeJSON(w, http.StatusConflict, apiError{
		Status: "error",
		Reason: "flush rejected: session " + id + " has a dangling temporary handle",
	})
}
