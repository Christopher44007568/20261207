package api

import (
	"net/http"

	"github.com/local/record-threeway-merge/internal/engine"
)

func (s *Server) startMerge(w http.ResponseWriter, r *http.Request) {
	var in engine.StartMergeInput
	if !decode(w, r, &in) {
		return
	}
	in.ObjectID = r.PathValue("objectID")
	in.RecordID = r.PathValue("recordID")
	session, err := s.eng.StartMerge(in)
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusCreated, session.View())
}

func (s *Server) listSessions(w http.ResponseWriter, r *http.Request) {
	sessions := s.eng.ListSessions(r.PathValue("objectID"))
	views := make([]engine.SessionView, 0, len(sessions))
	for _, session := range sessions {
		views = append(views, session.View())
	}
	writeJSON(w, http.StatusOK, views)
}

func (s *Server) getSession(w http.ResponseWriter, r *http.Request) {
	session, err := s.eng.GetSession(r.PathValue("objectID"), r.PathValue("sessionID"))
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, session.View())
}

func (s *Server) chooseField(w http.ResponseWriter, r *http.Request) {
	var in engine.FieldChoiceInput
	if !decode(w, r, &in) {
		return
	}
	session, err := s.eng.ChooseField(r.PathValue("objectID"), r.PathValue("sessionID"), in)
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, session.View())
}

func (s *Server) undo(w http.ResponseWriter, r *http.Request) {
	session, err := s.eng.Undo(r.PathValue("objectID"), r.PathValue("sessionID"))
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, session.View())
}

func (s *Server) commit(w http.ResponseWriter, r *http.Request) {
	session, err := s.eng.Commit(r.PathValue("objectID"), r.PathValue("sessionID"))
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, session.View())
}

func (s *Server) cancel(w http.ResponseWriter, r *http.Request) {
	session, err := s.eng.Cancel(r.PathValue("objectID"), r.PathValue("sessionID"))
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, session.View())
}

func (s *Server) retry(w http.ResponseWriter, r *http.Request) {
	var in engine.RetryMergeInput
	if !decode(w, r, &in) {
		return
	}
	session, err := s.eng.RetryMerge(r.PathValue("sessionID"), in)
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusCreated, session.View())
}
