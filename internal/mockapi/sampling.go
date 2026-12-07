package mockapi

import (
	"net/http"
	"time"
)

type sampleRequest struct {
	SessionID     string  `json:"sessionId"`
	PageID        string  `json:"pageId"`
	InteractionID string  `json:"interactionId"`
	Kind          string  `json:"kind"`
	Target        string  `json:"target"`
	RoundID       string  `json:"roundId"`
	StartedAt     string  `json:"startedAt"`
	ClientLatency float64 `json:"clientLatencyMs"`
}

func (h *Handler) sampleInteraction(w http.ResponseWriter, r *http.Request) {
	var body sampleRequest
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}
	if body.SessionID == "" || body.InteractionID == "" || body.PageID == "" {
		writeError(w, http.StatusBadRequest, "missing_fields", "会话、页面与交互 ID 均不能为空")
		return
	}
	session, ok := h.lookupSession(body.SessionID)
	if !ok {
		writeError(w, http.StatusConflict, "unknown_session", "会话已释放，请重新开始采样")
		return
	}
	if session.PageID != body.PageID {
		writeError(w, http.StatusConflict, "page_mismatch", "旧页面指标已被隔离")
		return
	}
	key := jobKey(body.SessionID, body.InteractionID)
	if cached, ok := h.cachedResult(key); ok {
		writeJSON(w, http.StatusOK, cached)
		return
	}

	scenario := h.scenario(session.ScenarioID)
	job := &activeJob{cancel: make(chan struct{})}
	h.mu.Lock()
	if existing, running := h.jobs[key]; running {
		existing.stop()
	}
	h.jobs[key] = job
	h.mu.Unlock()

	timer := time.NewTimer(time.Duration(scenario.LatencyMs) * time.Millisecond)
	defer timer.Stop()
	select {
	case <-r.Context().Done():
		h.releaseJob(key)
		return
	case <-job.cancel:
		h.releaseJob(key)
		writeError(w, http.StatusConflict, "canceled", "采样任务已取消，迟到结果已丢弃")
		return
	case <-timer.C:
	}

	result := resultForScenario(scenario.ID)
	result.Revision = 1
	result.Immutable = true
	result.SessionID = body.SessionID
	result.PageID = body.PageID
	result.InteractionID = body.InteractionID
	result.ScenarioID = scenario.ID
	result.ScenarioLabel = scenario.Name
	result.CapturedAt = time.Now().UTC()

	h.mu.Lock()
	select {
	case <-job.cancel:
		h.mu.Unlock()
		h.releaseJob(key)
		writeError(w, http.StatusConflict, "canceled", "采样任务已取消，迟到结果已丢弃")
		return
	default:
	}
	h.results[key] = result
	delete(h.jobs, key)
	h.mu.Unlock()

	writeJSON(w, http.StatusOK, result)
}

func (h *Handler) cachedResult(key string) (Result, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	result, ok := h.results[key]
	return result, ok
}
