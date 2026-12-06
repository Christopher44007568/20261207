package api

import (
	"encoding/json"
	"net/http"

	"github.com/local/multitab-audit/internal/service"
)

func decode(r *http.Request, dst any) error {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	return dec.Decode(dst)
}

func (s *Server) createBatch(w http.ResponseWriter, r *http.Request) error {
	var in service.CreateBatchInput
	if err := decode(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return nil
	}
	batch, err := s.svc.CreateBatch(in)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusCreated, batch)
	return nil
}

func (s *Server) listBatches(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.svc.ListBatches())
}

func (s *Server) getBatch(w http.ResponseWriter, r *http.Request) {
	batch, err := s.svc.GetBatch(r.PathValue("batchID"))
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, batch)
}

func (s *Server) addRecords(w http.ResponseWriter, r *http.Request) error {
	var in []service.RecordInput
	if err := decode(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return nil
	}
	added, err := s.svc.AddRecords(r.PathValue("batchID"), in)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusCreated, added)
	return nil
}
