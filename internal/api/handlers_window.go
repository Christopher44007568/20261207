package api

import (
	"net/http"

	"github.com/local/multitab-audit/internal/service"
)

func (s *Server) registerWindow(w http.ResponseWriter, r *http.Request) error {
	var in service.RegisterWindowInput
	if err := decode(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return nil
	}
	window, err := s.svc.RegisterWindow(in)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusCreated, window)
	return nil
}

func (s *Server) listWindows(w http.ResponseWriter, r *http.Request) {
	windows, err := s.svc.ListWindows(r.PathValue("batchID"))
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, windows)
}

func (s *Server) heartbeat(w http.ResponseWriter, r *http.Request) error {
	window, err := s.svc.Heartbeat(r.PathValue("windowID"))
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, window)
	return nil
}

func (s *Server) markOffline(w http.ResponseWriter, r *http.Request) error {
	window, err := s.svc.MarkOffline(r.PathValue("windowID"))
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, window)
	return nil
}

func (s *Server) reconnect(w http.ResponseWriter, r *http.Request) {
	report, err := s.svc.Reconnect(r.PathValue("windowID"))
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, report)
}

func (s *Server) evidence(w http.ResponseWriter, r *http.Request) {
	view, err := s.svc.Evidence(r.PathValue("windowID"), r.PathValue("recordID"))
	if err != nil {
		writeError(w, mapError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) submit(w http.ResponseWriter, r *http.Request) error {
	var in service.SubmissionInput
	if err := decode(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return nil
	}
	sub, replayed, err := s.svc.Submit(r.PathValue("windowID"), in)
	if err != nil {
		return err
	}
	status := http.StatusCreated
	if replayed {
		status = http.StatusOK
	}
	writeJSON(w, status, map[string]any{"submission": sub, "replayed": replayed})
	return nil
}
