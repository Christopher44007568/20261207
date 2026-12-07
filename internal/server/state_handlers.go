package server

import (
	"errors"
	"net/http"

	"readingmarker/internal/marker"
)

type stateView struct {
	*marker.Snapshot
	Summary []marker.SummaryRow   `json:"summary"`
	Overall marker.OverallSummary `json:"overall"`
}

func (s *Server) getState(w http.ResponseWriter, r *http.Request) {
	snapshot := s.store.Snapshot()
	summary, overall := s.store.Summarize()
	writeJSON(w, http.StatusOK, stateView{Snapshot: &snapshot, Summary: summary, Overall: overall})
}

func (s *Server) getDocument(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"document": s.store.Document()})
}

func (s *Server) getSummary(w http.ResponseWriter, r *http.Request) {
	chapters, overall := s.store.Summarize()
	writeJSON(w, http.StatusOK, map[string]any{"chapters": chapters, "overall": overall})
}

type setMarkRequest struct {
	Status marker.Status `json:"status"`
	Note   string        `json:"note"`
	Source marker.Source `json:"source"`
}

func (s *Server) setMark(w http.ResponseWriter, r *http.Request) {
	var request setMarkRequest
	if err := decodeBody(r, &request); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_BODY", err.Error())
		return
	}
	if request.Source.Kind == "" {
		request.Source = marker.ManualSource("ui", "控制台手工标记")
	}
	mark, err := s.store.SetMark(r.PathValue("paragraphId"), request.Status, request.Source, request.Note)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if err := s.persist(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "PERSIST_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"mark": mark})
}

type batchMarksRequest struct {
	Marks []marker.MarkInput `json:"marks"`
}

func (s *Server) batchMarks(w http.ResponseWriter, r *http.Request) {
	var request batchMarksRequest
	if err := decodeBody(r, &request); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_BODY", err.Error())
		return
	}
	marks, err := s.store.BatchSetMarks(request.Marks)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if err := s.persist(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "PERSIST_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"marks": marks, "count": len(marks)})
}

func (s *Server) listPending(w http.ResponseWriter, r *http.Request) {
	pending := s.store.Pending()
	writeJSON(w, http.StatusOK, map[string]any{"pending": pending, "count": len(pending)})
}

type resolvePendingRequest struct {
	Action      string `json:"action"`
	ParagraphID string `json:"paragraphId"`
}

func (s *Server) resolvePending(w http.ResponseWriter, r *http.Request) {
	var request resolvePendingRequest
	if err := decodeBody(r, &request); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_BODY", err.Error())
		return
	}
	item, mark, err := s.store.ResolvePending(r.PathValue("id"), request.Action, request.ParagraphID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if err := s.persist(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "PERSIST_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"pending": item, "mark": mark})
}

func writeDomainError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, marker.ErrParagraphUnknown), errors.Is(err, marker.ErrSessionNotFound),
		errors.Is(err, marker.ErrConflictNotFound), errors.Is(err, marker.ErrOrphanNotFound),
		errors.Is(err, marker.ErrCheckpointNotFound), errors.Is(err, marker.ErrRunNotFound):
		writeAPIError(w, http.StatusNotFound, "NOT_FOUND", err.Error())
	case errors.Is(err, marker.ErrSessionClosed), errors.Is(err, marker.ErrConflictResolved):
		writeAPIError(w, http.StatusConflict, "CONFLICT", err.Error())
	case errors.Is(err, marker.ErrUnknownStatus):
		writeAPIError(w, http.StatusBadRequest, "INVALID_STATUS", err.Error())
	default:
		writeAPIError(w, http.StatusBadRequest, "INVALID_REQUEST", err.Error())
	}
}
