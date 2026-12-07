package server

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strconv"
	"time"

	"layoutregression/internal/evidence"
	"layoutregression/internal/scenarios"
)

const maxDispatchBody = 16 << 20 // 16 MiB，足以承载三个场景的快照

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"service": "layout-stability-regressor",
		"time":    time.Now().UTC(),
	})
}

type scenarioDTO struct {
	scenarios.Scenario
	Manifest map[string]map[string]any `json:"manifest"`
}

func (s *Server) scenarioDTO(sc scenarios.Scenario) scenarioDTO {
	return scenarioDTO{Scenario: sc, Manifest: s.catalog.Manifest(sc)}
}

func (s *Server) handleListScenarios(w http.ResponseWriter, r *http.Request) {
	list := s.catalog.List()
	dtos := make([]scenarioDTO, 0, len(list))
	for _, sc := range list {
		dtos = append(dtos, s.scenarioDTO(sc))
	}
	writeJSON(w, http.StatusOK, map[string]any{"scenarios": dtos})
}

func (s *Server) handleGetScenario(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	sc, ok := s.catalog.Get(id)
	if !ok {
		writeAPIError(w, http.StatusNotFound, "SCENARIO_NOT_FOUND", "未知场景: "+id)
		return
	}
	writeJSON(w, http.StatusOK, s.scenarioDTO(sc))
}

// handleAsyncBlock 是异步区块场景的真实来源：延迟后返回 HTML 片段。
func (s *Server) handleAsyncBlock(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if id != "async-block" {
		writeAPIError(w, http.StatusNotFound, "SCENARIO_NOT_FOUND", "异步区块不属于场景: "+id)
		return
	}
	delayMs := 250
	if raw := r.URL.Query().Get("delay"); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v >= 0 && v <= 5000 {
			delayMs = v
		}
	}
	select {
	case <-time.After(time.Duration(delayMs) * time.Millisecond):
	case <-r.Context().Done():
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{
		"scenarioId": "async-block",
		"blockId":    "async-panel",
		"version":    "async-block-v1",
		"delayMs":    delayMs,
		"html":       scenarios.AsyncBlockHTML,
	})
}

func decodeDispatchRequest(w http.ResponseWriter, r *http.Request) (*DispatchRequest, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, maxDispatchBody)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		writeAPIError(w, http.StatusRequestEntityTooLarge, "BODY_TOO_LARGE", "请求体超过 16MiB 或读取失败")
		return nil, false
	}
	var req DispatchRequest
	if err := json.Unmarshal(body, &req); err != nil {
		writeAPIError(w, http.StatusBadRequest, "BAD_REQUEST", "请求不是合法 JSON: "+err.Error())
		return nil, false
	}
	if len(req.Items) == 0 {
		writeAPIError(w, http.StatusBadRequest, "NO_ITEMS", "至少需要一个场景快照项")
		return nil, false
	}
	if req.RunID == "" {
		req.RunID = newRunID()
	}
	return &req, true
}

func newRunID() string {
	return fmt.Sprintf("lr-%d-%04x", time.Now().UnixMilli(), time.Now().Nanosecond()%0xffff)
}

// handleDispatchStream 以 NDJSON 分别下发每个并发场景的结果。
func (s *Server) handleDispatchStream(w http.ResponseWriter, r *http.Request) {
	req, ok := decodeDispatchRequest(w, r)
	if !ok {
		return
	}
	if req.InjectFault {
		writeAPIError(w, http.StatusInternalServerError, "INJECTED_RUN_FAILURE", "故障注入：本次并发回归整体失败，客户端必须丢弃本轮结果并展示失败态")
		return
	}

	w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	flusher, _ := w.(http.Flusher)

	writeEvent(w, map[string]any{"type": "run-start", "runId": req.RunID, "scenarioIds": scenarioIDs(req.Items)})
	if flusher != nil {
		flusher.Flush()
	}

	events := s.dispatcher.DispatchConcurrent(r.Context(), req, func(ev ItemEvent) {
		if err := writeEvent(w, ev); err != nil {
			return
		}
		if flusher != nil {
			flusher.Flush()
		}
	})
	s.persistEvidence(req, events, "batch-or-single")

	writeEvent(w, map[string]any{
		"type":       "run-complete",
		"runId":      req.RunID,
		"dispatched": len(events),
	})
	if flusher != nil {
		flusher.Flush()
	}
}

// handleDispatchJSON 是普通 JSON 并发接口：服务端并发计算后一次性返回各场景结果。
func (s *Server) handleDispatchJSON(w http.ResponseWriter, r *http.Request) {
	req, ok := decodeDispatchRequest(w, r)
	if !ok {
		return
	}
	if req.InjectFault {
		writeAPIError(w, http.StatusInternalServerError, "INJECTED_RUN_FAILURE", "故障注入：本次并发回归整体失败")
		return
	}
	events := s.dispatcher.DispatchConcurrent(r.Context(), req, nil)
	s.persistEvidence(req, events, "json")
	writeJSON(w, http.StatusOK, map[string]any{"runId": req.RunID, "events": events})
}

func scenarioIDs(items []DispatchItem) []string {
	ids := make([]string, 0, len(items))
	for _, it := range items {
		ids = append(ids, it.ScenarioID)
	}
	return ids
}

func writeEvent(w io.Writer, v any) error {
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	return enc.Encode(v)
}

func (s *Server) handleListEvidence(w http.ResponseWriter, r *http.Request) {
	metas, err := s.store.List(r.URL.Query().Get("scenarioId"))
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, "EVIDENCE_READ_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"evidence": metas})
}

func (s *Server) handleGetEvidence(w http.ResponseWriter, r *http.Request) {
	runID := r.PathValue("runId")
	bundle, err := s.store.Get(runID)
	if err != nil {
		writeAPIError(w, http.StatusNotFound, "EVIDENCE_NOT_FOUND", "未找到历史证据: "+runID)
		return
	}
	writeJSON(w, http.StatusOK, bundle)
}

func (s *Server) handleCleanScenario(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, ok := s.catalog.Get(id); !ok {
		writeAPIError(w, http.StatusNotFound, "SCENARIO_NOT_FOUND", "未知场景: "+id)
		return
	}
	preserved, rec, err := s.store.CleanScenario(id)
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, "CLEAN_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"scenarioId":        id,
		"cleaned":           true,
		"preservedEvidence": preserved,
		"cleanupAt":         rec.At,
		"message":           "场景实时状态已清理，历史证据保留",
	})
}

func mustRaw(v any) json.RawMessage {
	b, err := json.Marshal(v)
	if err != nil {
		return json.RawMessage(`null`)
	}
	return b
}

// persistEvidence 把一次运行的完整快照与结果写入只追加证据库。
func (s *Server) persistEvidence(req *DispatchRequest, events []ItemEvent, mode string) {
	titleByID := map[string]string{}
	for _, sc := range s.catalog.List() {
		titleByID[sc.ID] = sc.Title
	}
	bundle := &evidence.Bundle{RunID: req.RunID, CreatedAt: time.Now().UTC(), Mode: mode}
	metas := make([]evidence.Meta, 0, len(req.Items))
	for i, item := range req.Items {
		rec := evidence.ItemRecord{
			ScenarioID: item.ScenarioID,
			Title:      titleByID[item.ScenarioID],
			Policy:     mustRaw(item.Policy),
			Before:     mustRaw(item.Before),
			After:      mustRaw(item.After),
		}
		var ev *ItemEvent
		if i < len(events) {
			ev = &events[i]
		}
		meta := evidence.Meta{RunID: req.RunID, ScenarioID: item.ScenarioID, Title: rec.Title, CreatedAt: time.Now().UTC()}
		switch {
		case ev != nil && ev.Type == "scenario-result" && ev.Result != nil:
			rec.Result = mustRaw(ev.Result)
			meta.Status = "result"
			meta.Verdict = ev.Result.Verdict
			meta.Moved = ev.Result.Summary.Moved
			meta.Hidden = ev.Result.Summary.Hidden
			meta.Accepted = ev.Result.Summary.Accepted
		case ev != nil && ev.Error != nil:
			rec.Error = ev.Error.Message
			meta.Status = "error"
		default:
			rec.Error = "no dispatch event"
			meta.Status = "error"
		}
		bundle.Items = append(bundle.Items, rec)
		metas = append(metas, meta)
	}
	if err := s.store.SaveBundle(bundle, metas); err != nil {
		log.Printf("persist evidence run=%s: %v", req.RunID, err)
	}
}
