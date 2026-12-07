package api

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/local/record-threeway-merge/internal/engine"
)

type Server struct {
	eng *engine.Engine
	mux *http.ServeMux
}

func NewServer(eng *engine.Engine) *Server {
	s := &Server{eng: eng, mux: http.NewServeMux()}
	s.routes()
	return s
}

func (s *Server) Handler() http.Handler { return s.mux }

func (s *Server) routes() {
	m := s.mux
	m.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	m.HandleFunc("PUT /v1/objects/{objectID}/schema", s.putSchema)
	m.HandleFunc("GET /v1/objects/{objectID}/schema", s.getSchema)

	m.HandleFunc("PUT /v1/objects/{objectID}/records/{recordID}", s.saveRecord)
	m.HandleFunc("GET /v1/objects/{objectID}/records/{recordID}", s.getRecord)

	m.HandleFunc("POST /v1/objects/{objectID}/records/{recordID}/merge-sessions", s.startMerge)
	m.HandleFunc("GET /v1/objects/{objectID}/merge-sessions", s.listSessions)
	m.HandleFunc("GET /v1/objects/{objectID}/merge-sessions/{sessionID}", s.getSession)
	m.HandleFunc("POST /v1/objects/{objectID}/merge-sessions/{sessionID}/choices", s.chooseField)
	m.HandleFunc("POST /v1/objects/{objectID}/merge-sessions/{sessionID}/undo", s.undo)
	m.HandleFunc("POST /v1/objects/{objectID}/merge-sessions/{sessionID}/commit", s.commit)
	m.HandleFunc("POST /v1/objects/{objectID}/merge-sessions/{sessionID}/cancel", s.cancel)
	m.HandleFunc("POST /v1/objects/{objectID}/merge-sessions/{sessionID}/retry", s.retry)
}

type apiError struct {
	Error  string `json:"error"`
	Status string `json:"status"`
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if body != nil {
		_ = json.NewEncoder(w).Encode(body)
	}
}

func writeError(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, apiError{Error: err.Error(), Status: http.StatusText(status)})
}

// mapError gives every engine failure an explicit, documented status.
func mapError(err error) int {
	switch {
	case errors.Is(err, engine.ErrNotFound):
		return http.StatusNotFound
	case errors.Is(err, engine.ErrValidation), errors.Is(err, engine.ErrFieldNotWritable):
		return http.StatusUnprocessableEntity
	case errors.Is(err, engine.ErrVersionMismatch), errors.Is(err, engine.ErrSessionStale):
		return http.StatusConflict
	case errors.Is(err, engine.ErrConflict), errors.Is(err, engine.ErrSessionClosed),
		errors.Is(err, engine.ErrUnresolved):
		return http.StatusConflict
	default:
		return http.StatusInternalServerError
	}
}

func decode(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return false
	}
	return true
}
