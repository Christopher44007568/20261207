package api

import (
	"encoding/json"
	"net/http"

	"github.com/local/multitab-audit/internal/service"
)

func (s *Server) audit(w http.ResponseWriter, r *http.Request) {
	filter := service.AuditFilter{
		Category:      r.URL.Query().Get("category"),
		DisagreedOnly: r.URL.Query().Get("disagreed") == "true",
	}
	items, err := s.svc.Audit(r.PathValue("batchID"), filter)
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":   items,
		"filters": filter,
		"note":    "filters only change visibility; hidden items keep their choices and adjudications",
	})
}

func (s *Server) adjudicate(w http.ResponseWriter, r *http.Request) error {
	var in service.AdjudicateInput
	if err := decode(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return nil
	}
	adj, err := s.svc.Adjudicate(r.PathValue("batchID"), in)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, adj)
	return nil
}

type bulkRequest struct {
	RecordIDs []string `json:"record_ids"`
	Action    string   `json:"action"`
	Reason    string   `json:"reason"`
}

func (s *Server) adjudicateBulk(w http.ResponseWriter, r *http.Request) error {
	var in bulkRequest
	if err := decode(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return nil
	}
	result, err := s.svc.AdjudicateMany(r.PathValue("batchID"), in.RecordIDs, in.Action, in.Reason)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, result)
	return nil
}

type restoreRequest struct {
	Reason string `json:"reason"`
}

func (s *Server) restore(w http.ResponseWriter, r *http.Request) error {
	var in restoreRequest
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil && err.Error() != "EOF" {
		writeError(w, http.StatusBadRequest, err)
		return nil
	}
	adj, err := s.svc.RestoreOriginal(r.PathValue("batchID"), r.PathValue("recordID"), in.Reason)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, adj)
	return nil
}

func (s *Server) listAdjudications(w http.ResponseWriter, r *http.Request) {
	adjs, err := s.svc.ListAdjudications(r.PathValue("batchID"))
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, adjs)
}
