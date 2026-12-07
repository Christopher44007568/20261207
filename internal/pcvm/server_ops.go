package pcvm

import (
	"net/http"
)

func (s *Server) handleGetDraft(w http.ResponseWriter, r *http.Request) {
	req := draftRequestFromQuery(r)
	if req.BizID == "" {
		writeAPIError(w, http.StatusBadRequest, ErrMissingBizID)
		return
	}
	draft := s.mgr.Drafts().GetRequest(req)
	writeJSON(w, http.StatusOK, map[string]any{"draft": draft})
}

func (s *Server) handleSaveDraft(w http.ResponseWriter, r *http.Request) {
	var req DraftRequest
	if err := decodeJSON(r, &req); err != nil {
		writeAPIError(w, http.StatusBadRequest, err)
		return
	}
	if req.BizID == "" {
		writeAPIError(w, http.StatusBadRequest, ErrMissingBizID)
		return
	}
	draft := s.mgr.Drafts().Save(req)
	writeJSON(w, http.StatusOK, map[string]any{"draft": draft})
}

func (s *Server) handleDeleteDraft(w http.ResponseWriter, r *http.Request) {
	req := draftRequestFromQuery(r)
	if req.BizID == "" {
		writeAPIError(w, http.StatusBadRequest, ErrMissingBizID)
		return
	}
	deleted := s.mgr.Drafts().Delete(req.Key())
	writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted, "key": req.Key()})
}

func draftRequestFromQuery(r *http.Request) DraftRequest {
	q := r.URL.Query()
	page, _ := optionalInt(q.Get("page"), 1)
	return DraftRequest{
		BizID:  BizID(q.Get("biz")),
		Filter: filterFromQuery(q),
		Page:   page,
	}
}

type startBatchRequest struct {
	BizID   BizID           `json:"bizId"`
	Records []VersionRecord `json:"records"`
}

func (s *Server) handleStartBatch(w http.ResponseWriter, r *http.Request) {
	var req startBatchRequest
	if err := decodeJSON(r, &req); err != nil {
		writeAPIError(w, http.StatusBadRequest, err)
		return
	}
	if req.BizID == "" {
		writeAPIError(w, http.StatusBadRequest, ErrMissingBizID)
		return
	}
	if len(req.Records) == 0 {
		writeAPIError(w, http.StatusBadRequest, &pcvmError{msg: "records must not be empty"})
		return
	}
	batch := s.mgr.Batches().StartBatch(req.BizID, req.Records)
	writeJSON(w, http.StatusCreated, map[string]any{"batch": batch})
}

func (s *Server) handleListBatches(w http.ResponseWriter, r *http.Request) {
	biz := BizID(r.URL.Query().Get("biz"))
	writeJSON(w, http.StatusOK, map[string]any{"batches": s.mgr.Batches().List(biz)})
}

func (s *Server) handleGetBatch(w http.ResponseWriter, r *http.Request) {
	batch, err := s.mgr.Batches().Get(r.PathValue("id"))
	if err != nil {
		writeAPIError(w, statusForError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"batch": batch})
}

type receiptRequest struct {
	ReceiptID string `json:"receiptId"`
}

func (s *Server) handleDeliverReceipt(w http.ResponseWriter, r *http.Request) {
	var req receiptRequest
	if err := decodeJSON(r, &req); err != nil {
		writeAPIError(w, http.StatusBadRequest, err)
		return
	}
	batch, err := s.mgr.Batches().DeliverReceipt(r.PathValue("id"), req.ReceiptID)
	if err != nil {
		writeAPIError(w, statusForError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"batch": batch})
}

type createCheckpointRequest struct {
	BizID       BizID             `json:"bizId"`
	Name        string            `json:"name"`
	Note        string            `json:"note"`
	Conditions  map[string]string `json:"conditions"`
	DataVersion int64             `json:"dataVersion"`
}

func (s *Server) handleCreateCheckpoint(w http.ResponseWriter, r *http.Request) {
	var req createCheckpointRequest
	if err := decodeJSON(r, &req); err != nil {
		writeAPIError(w, http.StatusBadRequest, err)
		return
	}
	if req.BizID == "" {
		writeAPIError(w, http.StatusBadRequest, ErrMissingBizID)
		return
	}
	if len(req.Conditions) == 0 {
		writeAPIError(w, http.StatusBadRequest, &pcvmError{msg: "conditions must not be empty"})
		return
	}
	name := req.Name
	if name == "" {
		name = "检查点 " + string(req.BizID)
	}
	cp := s.mgr.Checkpoints().Create(req.BizID, name, req.Conditions, req.DataVersion, req.Note)
	writeJSON(w, http.StatusCreated, map[string]any{"checkpoint": cp})
}

func (s *Server) handleListCheckpoints(w http.ResponseWriter, r *http.Request) {
	biz := BizID(r.URL.Query().Get("biz"))
	writeJSON(w, http.StatusOK, map[string]any{"checkpoints": s.mgr.Checkpoints().List(biz)})
}

func (s *Server) handleRollbackCheckpoint(w http.ResponseWriter, r *http.Request) {
	cp, err := s.mgr.Checkpoints().Rollback(r.PathValue("id"))
	if err != nil {
		writeAPIError(w, statusForError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"rolledBack": true,
		"checkpoint": cp,
		"hint":       "后续 /api/pages 请求会按该检查点条件隐藏不匹配记录，缓存本身不删除",
	})
}

func (s *Server) handleClearCheckpoint(w http.ResponseWriter, r *http.Request) {
	var body struct {
		BizID BizID `json:"bizId"`
	}
	if r.ContentLength != 0 {
		if err := decodeJSON(r, &body); err != nil {
			writeAPIError(w, http.StatusBadRequest, err)
			return
		}
	}
	if body.BizID == "" {
		writeAPIError(w, http.StatusBadRequest, ErrMissingBizID)
		return
	}
	s.mgr.Checkpoints().ClearActive(body.BizID)
	writeJSON(w, http.StatusOK, map[string]any{"cleared": true, "bizId": string(body.BizID)})
}
