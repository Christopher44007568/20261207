package api

import (
	"encoding/json"
	"net/http"

	"github.com/local/multitab-audit/internal/service"
)

func (s *Server) createMerge(w http.ResponseWriter, r *http.Request) error {
	var in service.CreateMergeInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil && err.Error() != "EOF" {
		writeError(w, http.StatusBadRequest, err)
		return nil
	}
	draft, err := s.svc.CreateMerge(r.PathValue("batchID"), in)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusCreated, draft)
	return nil
}

func (s *Server) listMerges(w http.ResponseWriter, r *http.Request) {
	drafts, err := s.svc.ListMerges(r.PathValue("batchID"))
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, drafts)
}

func (s *Server) getMerge(w http.ResponseWriter, r *http.Request) {
	draft, err := s.svc.GetMerge(r.PathValue("mergeID"))
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, draft)
}

func (s *Server) commitMerge(w http.ResponseWriter, r *http.Request) error {
	draft, err := s.svc.CommitMerge(r.PathValue("mergeID"))
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, draft)
	return nil
}

func (s *Server) cancelMerge(w http.ResponseWriter, r *http.Request) error {
	draft, err := s.svc.CancelMerge(r.PathValue("mergeID"))
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, draft)
	return nil
}
