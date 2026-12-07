package mockbackend

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"offlinequeue/internal/backend"
)

// Handler exposes the mock change backend over HTTP. Routes are relative so
// the same handler can be mounted at "/" or "/mock/".
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /changes/replay", s.handleReplay)
	mux.HandleFunc("GET /records/{id}", s.handleGetRecord)
	mux.HandleFunc("POST /control/timeout-once", s.handleTimeoutOnce)
	mux.HandleFunc("POST /reset", s.handleReset)
	mux.HandleFunc("GET /state", s.handleState)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "service": "offline-change-mock"})
	})
	return mux
}

func (s *Server) handleReplay(w http.ResponseWriter, r *http.Request) {
	var req backend.Request
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, &backend.APIError{Code: "invalid_json", Message: err.Error(), HTTPStatus: http.StatusBadRequest})
		return
	}
	if req.OperationID == "" || req.RecordID == "" || req.Kind == "" {
		writeError(w, http.StatusBadRequest, &backend.APIError{
			Code: "invalid_request", Message: "operationId, recordId and kind are required", HTTPStatus: http.StatusBadRequest,
		})
		return
	}
	if key := r.Header.Get("Idempotency-Key"); key != "" && key != req.OperationID {
		writeError(w, http.StatusBadRequest, &backend.APIError{
			Code: "idempotency_key_mismatch", Message: "Idempotency-Key must equal operationId", HTTPStatus: http.StatusBadRequest,
		})
		return
	}
	receipt, err := s.Apply(r.Context(), req)
	if err != nil {
		var apiErr *backend.APIError
		if errors.As(err, &apiErr) {
			writeError(w, apiErr.HTTPStatus, apiErr)
			return
		}
		writeError(w, http.StatusInternalServerError, &backend.APIError{Code: "mock_failure", Message: err.Error(), HTTPStatus: http.StatusInternalServerError})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "receipt": receipt})
}

func (s *Server) handleGetRecord(w http.ResponseWriter, r *http.Request) {
	rec, err := s.GetRecord(r.Context(), r.PathValue("id"))
	if err != nil {
		writeBackendError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "record": rec})
}

func (s *Server) handleTimeoutOnce(w http.ResponseWriter, r *http.Request) {
	var body struct {
		OperationID string `json:"operationId"`
		DelayMS     int    `json:"delayMs"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&body)
	}
	delay := time.Duration(body.DelayMS) * time.Millisecond
	s.ArmTimeoutOnce(body.OperationID, delay)
	writeJSON(w, http.StatusAccepted, map[string]any{
		"ok": true, "armed": body.OperationID, "delayMs": body.DelayMS, "once": true,
	})
}

func (s *Server) handleReset(w http.ResponseWriter, _ *http.Request) {
	s.Reset()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reset": true})
}

func (s *Server) handleState(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "state": s.SnapshotState()})
}

func writeBackendError(w http.ResponseWriter, err error) {
	var apiErr *backend.APIError
	if errors.As(err, &apiErr) {
		writeError(w, apiErr.HTTPStatus, apiErr)
		return
	}
	writeError(w, http.StatusInternalServerError, &backend.APIError{Code: "mock_failure", Message: err.Error(), HTTPStatus: http.StatusInternalServerError})
}

func writeError(w http.ResponseWriter, status int, apiErr *backend.APIError) {
	if status <= 0 {
		status = http.StatusInternalServerError
	}
	if apiErr.HTTPStatus == 0 {
		apiErr.HTTPStatus = status
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": apiErr})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

// ParseDelayMS is a small helper for command-line/test configuration.
func ParseDelayMS(raw string, fallback time.Duration) time.Duration {
	if raw == "" {
		return fallback
	}
	ms, err := strconv.Atoi(raw)
	if err != nil || ms < 0 {
		return fallback
	}
	return time.Duration(ms) * time.Millisecond
}
