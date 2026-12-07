package api

import (
	"net/http"

	"github.com/local/record-threeway-merge/internal/engine"
	"github.com/local/record-threeway-merge/internal/store"
)

func (s *Server) putSchema(w http.ResponseWriter, r *http.Request) {
	var sc store.Schema
	if !decode(w, r, &sc) {
		return
	}
	sc.ObjectID = r.PathValue("objectID")
	if err := s.eng.PutSchema(sc); err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, sc)
}

func (s *Server) getSchema(w http.ResponseWriter, r *http.Request) {
	sc, err := s.eng.GetSchema(r.PathValue("objectID"))
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, sc)
}

func (s *Server) saveRecord(w http.ResponseWriter, r *http.Request) {
	var in engine.SaveRecordInput
	if !decode(w, r, &in) {
		return
	}
	in.ObjectID = r.PathValue("objectID")
	in.RecordID = r.PathValue("recordID")
	rec, err := s.eng.SaveRecord(in)
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, rec)
}

func (s *Server) getRecord(w http.ResponseWriter, r *http.Request) {
	rec, err := s.eng.GetRecord(r.PathValue("objectID"), r.PathValue("recordID"))
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, rec)
}
