package server

import (
	"net/http"

	"readingmarker/internal/marker"
)

func (s *Server) beginSession(w http.ResponseWriter, r *http.Request) {
	session, err := s.store.BeginSession()
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": session})
}

func (s *Server) activeSession(w http.ResponseWriter, r *http.Request) {
	session, err := s.store.ActiveSession()
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"session": nil})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": session})
}

func (s *Server) getSession(w http.ResponseWriter, r *http.Request) {
	session, err := s.store.Session(r.PathValue("id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": session})
}

type touchDraftRequest struct {
	Status marker.Status `json:"status"`
	Note   string        `json:"note"`
}

func (s *Server) touchDraft(w http.ResponseWriter, r *http.Request) {
	var request touchDraftRequest
	if err := decodeBody(r, &request); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_BODY", err.Error())
		return
	}
	session, err := s.store.TouchDraft(r.PathValue("id"), r.PathValue("paragraphId"), marker.Draft{
		Status: request.Status,
		Note:   request.Note,
	})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if err := s.persist(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "PERSIST_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": session})
}

func (s *Server) discardDraft(w http.ResponseWriter, r *http.Request) {
	session, err := s.store.DiscardDraft(r.PathValue("id"), r.PathValue("paragraphId"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if err := s.persist(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "PERSIST_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": session})
}

func (s *Server) commitSession(w http.ResponseWriter, r *http.Request) {
	session, marks, err := s.store.CommitSession(r.PathValue("id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if err := s.persist(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "PERSIST_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": session, "marks": marks, "committed": len(marks)})
}

func (s *Server) closeSession(w http.ResponseWriter, r *http.Request) {
	session, err := s.store.CloseSession(r.PathValue("id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": session})
}

type mergeProbeRequest struct {
	SessionID   string             `json:"sessionId"`
	ParagraphID string             `json:"paragraphId"`
	Editor      marker.Draft       `json:"editor"`
	Incoming    marker.MergeChange `json:"incoming"`
}

func (s *Server) mergeProbe(w http.ResponseWriter, r *http.Request) {
	var request mergeProbeRequest
	if err := decodeBody(r, &request); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_BODY", err.Error())
		return
	}
	if request.ParagraphID == "" {
		request.ParagraphID = "p-ch1-02"
	}
	if request.Editor.Status == "" {
		request.Editor.Status = marker.StatusReview
	}
	if request.Editor.Note == "" {
		request.Editor.Note = "我的编辑"
	}
	if request.Incoming.Status == "" {
		request.Incoming.Status = marker.StatusSkipped
	}
	if request.Incoming.Note == "" {
		request.Incoming.Note = "后台合并到达的跳读结果"
	}
	if request.Incoming.Source.Kind == "" {
		request.Incoming.Source = marker.Source{Kind: "background-merge", Ref: "merge-probe", Label: "后台合并"}
	}
	conflict, err := s.store.BackgroundMerge(marker.MergeRequest(request))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if err := s.persist(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "PERSIST_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"conflict": conflict, "conflicts": s.store.Conflicts()})
}

func (s *Server) listConflicts(w http.ResponseWriter, r *http.Request) {
	conflicts := s.store.Conflicts()
	writeJSON(w, http.StatusOK, map[string]any{"conflicts": conflicts, "count": len(conflicts)})
}

type resolveConflictRequest struct {
	Choice string `json:"choice"`
}

func (s *Server) resolveConflict(w http.ResponseWriter, r *http.Request) {
	var request resolveConflictRequest
	if err := decodeBody(r, &request); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_BODY", err.Error())
		return
	}
	conflict, err := s.store.ResolveConflict(r.PathValue("id"), request.Choice)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if err := s.persist(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "PERSIST_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"conflict": conflict})
}
