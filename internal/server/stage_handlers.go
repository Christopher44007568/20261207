package server

import (
	"encoding/json"
	"errors"
	"net/http"

	"fluidlab/internal/stage"
)

type createRecordRequest struct {
	StageID  string `json:"stageId"`
	SourceID string `json:"sourceId"`
	Entry    stage.Entry
}

type modifyRequest struct {
	Entry   stage.Entry    `json:"entry"`
	Payload map[string]any `json:"payload"`
}

type batchRequest struct {
	Items []stage.BatchItem `json:"items"`
}

func (s *Server) listRecords(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"records": s.Stage.List()})
}

func (s *Server) createRecord(w http.ResponseWriter, r *http.Request) {
	var req createRecordRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "request body is not valid JSON", nil)
		return
	}
	if req.StageID == "" {
		req.StageID = "fluid-type"
	}
	if req.Entry == "" {
		req.Entry = stage.EntryPanel
	}
	writeJSON(w, http.StatusCreated, s.Stage.CreateRecord(req.StageID, req.SourceID, req.Entry))
}

func (s *Server) removeSource(w http.ResponseWriter, r *http.Request) {
	rec, err := s.Stage.RemoveSource(r.PathValue("id"))
	if err != nil {
		writeStageError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, rec)
}

func (s *Server) modifyRecord(w http.ResponseWriter, r *http.Request) {
	var req modifyRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "request body is not valid JSON", nil)
		return
	}
	rec, evidence, err := s.Stage.Modify(r.PathValue("id"), req.Entry, req.Payload)
	if err != nil {
		writeStageError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"record": rec, "conflict": evidence})
}

func (s *Server) endRecord(w http.ResponseWriter, r *http.Request) {
	rec, err := s.Stage.End(r.PathValue("id"))
	if err != nil {
		writeStageError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, rec)
}

func (s *Server) batchModify(w http.ResponseWriter, r *http.Request) {
	var req batchRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "request body is not valid JSON", nil)
		return
	}
	results := s.Stage.BatchModify(req.Items)
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

func (s *Server) listConflicts(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"conflicts": s.Stage.Conflicts()})
}

func writeStageError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, stage.ErrStageEnded):
		writeError(w, http.StatusConflict, "STAGE_ENDED", err.Error(), nil)
	case errors.Is(err, stage.ErrRecordNotFound):
		writeError(w, http.StatusNotFound, "NOT_FOUND", err.Error(), nil)
	default:
		writeError(w, http.StatusInternalServerError, "INTERNAL", err.Error(), nil)
	}
}
