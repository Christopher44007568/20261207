package main

import (
	"encoding/json"
	"net/http"
	"time"
)

// handleRecords 返回打印审环节中的批量记录列表。
func (s *store) handleRecords(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	type rec struct {
		ID       string `json:"id"`
		Title    string `json:"title"`
		Version  int    `json:"version"`
		HasDraft bool   `json:"hasDraft"`
	}
	out := make([]rec, 0, len(s.records))
	for _, id := range s.records {
		c, ok := s.currentContent(id)
		if !ok {
			continue
		}
		_, hasDraft := s.drafts[id]
		out = append(out, rec{ID: id, Title: c.Title, Version: c.Version, HasDraft: hasDraft})
	}
	writeJSON(w, http.StatusOK, map[string]any{"records": out})
}

// handleContent 返回记录当前版本的审批内容。
// 屏幕与打印两种预览共用此版本。
func (s *store) handleContent(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if s.maybeFail(w, r, "content:"+id) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.currentContent(id)
	if !ok {
		writeErr(w, http.StatusNotFound, "record not found")
		return
	}
	writeJSON(w, http.StatusOK, c)
}

// handlePrintPreview 生成打印预览结果，按内容版本区分缓存。
func (s *store) handlePrintPreview(w http.ResponseWriter, r *http.Request) {
	var req struct {
		RecordID string `json:"recordId"`
		Version  int    `json:"version"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid body")
		return
	}
	if s.maybeFail(w, r, "preview:"+req.RecordID) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.currentContent(req.RecordID)
	if !ok || c.Version != req.Version {
		writeErr(w, http.StatusConflict, "content version mismatch")
		return
	}
	// 同内容版本的预览结果复用 resultVersion 序列，结果按版本区分。
	results := s.previews[req.RecordID]
	missing := []string{}
	for _, f := range c.Fields {
		if f.Required && f.Value == "" {
			missing = append(missing, f.Key)
		}
	}
	res := PreviewResult{
		RecordID:      req.RecordID,
		Version:       req.Version,
		ResultVersion: len(results) + 1,
		PageCount:     1 + len(c.Rows)/12,
		MissingFields: missing,
		CreatedAt:     time.Now().Format(time.RFC3339),
	}
	if len(missing) > 0 {
		res.Warnings = append(res.Warnings, "存在缺失必填字段")
	}
	s.previews[req.RecordID] = append(results, res)
	writeJSON(w, http.StatusOK, res)
}

// handleGetDraft 恢复对应记录的草稿；批量处理时各记录互不干扰。
func (s *store) handleGetDraft(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	s.mu.Lock()
	defer s.mu.Unlock()
	d, ok := s.drafts[id]
	if !ok {
		writeJSON(w, http.StatusOK, map[string]any{"draft": nil})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"draft": d})
}

func (s *store) handlePutDraft(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var d Draft
	if err := json.NewDecoder(r.Body).Decode(&d); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid body")
		return
	}
	d.RecordID = id
	s.mu.Lock()
	s.drafts[id] = &d
	s.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"saved": true, "recordId": id})
}

func (s *store) handleCheckpoints(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{
		"checkpoints":  s.checkpoints,
		"rolledBackTo": s.rolledBackTo,
	})
}

// handleRollback 把打印审环节模块回退到旧检查点：
// 该检查点之后的历史置为只读，当前操作在新版本线上继续。
func (s *store) handleRollback(w http.ResponseWriter, r *http.Request) {
	var req struct {
		CheckpointID string `json:"checkpointId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid body")
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	found := false
	for _, cp := range s.checkpoints {
		if cp.ID == req.CheckpointID {
			found = true
			break
		}
	}
	if !found {
		writeErr(w, http.StatusNotFound, "checkpoint not found")
		return
	}
	s.rolledBackTo = req.CheckpointID
	writeJSON(w, http.StatusOK, map[string]any{
		"rolledBackTo":    s.rolledBackTo,
		"historyReadOnly": true,
		"message":         "已回退到检查点 " + req.CheckpointID + "，其后历史只读，当前操作继续",
	})
}
