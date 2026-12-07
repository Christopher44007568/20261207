package arbitration

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
)

// Handler exposes the arbitration store over HTTP.
type Handler struct {
	Store *Store
}

// NewHandler wires the store to its routes on the given mux.
func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/arbitrations", h.list)
	mux.HandleFunc("POST /api/arbitrations", h.create)
	mux.HandleFunc("GET /api/arbitrations/version", h.version)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	var d Decision
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&d); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": "invalid decision body: " + err.Error(),
		})
		return
	}
	if d.ID == "" || d.Command == "" || d.Source == "" || d.Verdict == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": "id, command, source and verdict are required",
		})
		return
	}
	resp, created := h.Store.Accept(d)
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, status, resp)
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	after := int64(0)
	if raw := r.URL.Query().Get("after"); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v < 0 {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": "after must be a non-negative integer",
			})
			return
		}
		after = v
	}
	resp, err := h.Store.Since(after)
	if errors.Is(err, ErrUnknownVersion) {
		writeJSON(w, http.StatusConflict, map[string]string{
			"error": "requested version is ahead of the service",
		})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{
			"error": err.Error(),
		})
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) version(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"service":      h.Store.service,
		"latest":       h.Store.LatestVersion(),
		"responseTime": h.Store.now().UTC(),
	})
}
