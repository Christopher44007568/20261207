package httpapi

import (
	"encoding/json"
	"net/http"

	"cachepreview/internal/cachepreview"
)

type selectionRequest struct {
	Selection []string `json:"selection"`
}

type importRequest struct {
	Payload json.RawMessage `json:"payload"`
}

func (s *Server) handleScan(w http.ResponseWriter, r *http.Request) {
	preview := s.manager.Scan()
	writeJSON(w, http.StatusCreated, Envelope{
		OK:     true,
		Status: string(preview.Status),
		Data:   preview,
	})
}

func (s *Server) handleGet(w http.ResponseWriter, r *http.Request) {
	session, err := s.manager.Get(r.PathValue("id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, Envelope{
		OK:     true,
		Status: string(session.Preview.Status),
		Data:   session,
	})
}

func (s *Server) handleSelect(w http.ResponseWriter, r *http.Request) {
	var request selectionRequest
	if err := decodeJSON(r, &request); err != nil {
		writeJSON(w, http.StatusBadRequest, Envelope{
			OK:    false,
			Error: &APIError{Code: "invalid_json", Message: "invalid JSON body"},
		})
		return
	}
	preview, err := s.manager.Select(r.PathValue("id"), request.Selection)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, Envelope{
		OK:     true,
		Status: string(preview.Status),
		Data:   preview,
	})
}

func (s *Server) handleStale(w http.ResponseWriter, r *http.Request) {
	if err := s.manager.MarkStale(r.PathValue("id")); err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, Envelope{OK: true, Status: string(cachepreview.PreviewStale)})
}

func (s *Server) handleExecute(w http.ResponseWriter, r *http.Request) {
	report, err := s.manager.Execute(r.PathValue("id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if report.Failure != nil {
		writeJSON(w, http.StatusConflict, Envelope{
			OK:     false,
			Status: string(report.Status),
			Data:   report,
		})
		return
	}
	writeJSON(w, http.StatusOK, Envelope{
		OK:     true,
		Status: string(report.Status),
		Data:   report,
	})
}

func (s *Server) handleImport(w http.ResponseWriter, r *http.Request) {
	var request importRequest
	if err := decodeJSON(r, &request); err != nil {
		writeJSON(w, http.StatusBadRequest, Envelope{
			OK:    false,
			Error: &APIError{Code: "invalid_json", Message: "invalid JSON body"},
		})
		return
	}
	if len(request.Payload) == 0 {
		request.Payload = []byte(`{}`)
	}
	preview, err := s.manager.Import(request.Payload)
	if err != nil {
		writeJSON(w, http.StatusUnprocessableEntity, Envelope{
			OK:    false,
			Error: &APIError{Code: "import_failed", Message: err.Error()},
		})
		return
	}
	writeJSON(w, http.StatusCreated, Envelope{
		OK:     true,
		Status: string(preview.Status),
		Data:   preview,
	})
}
