package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
)

// API exposes the layout store and orchestrator over HTTP.
type API struct {
	store *Store
	orch  *Orchestrator
}

func NewAPI(store *Store, orch *Orchestrator) *API {
	return &API{store: store, orch: orch}
}

func (a *API) Routes() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/layout", a.getLayout)
	mux.HandleFunc("PUT /api/layout", a.putLayout)
	mux.HandleFunc("POST /api/orchestrate", a.startRun)
	mux.HandleFunc("GET /api/runs", a.listRuns)
	mux.HandleFunc("GET /api/runs/{id}", a.getRun)
	return mux
}

func (a *API) getLayout(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, a.store.Get())
}

type putLayoutRequest struct {
	BaseVersion int64   `json:"baseVersion"`
	Layout      *Layout `json:"layout"`
}

func (a *API) putLayout(w http.ResponseWriter, r *http.Request) {
	var req putLayoutRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Layout == nil {
		writeError(w, http.StatusBadRequest, "invalid body: need {baseVersion, layout}")
		return
	}
	saved, err := a.store.Save(req.Layout, req.BaseVersion)
	if err != nil {
		var ve *ValidationError
		var ce *ConflictError
		switch {
		case errors.As(err, &ve):
			writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
				"error": "duplicate_or_invalid_names", "problems": ve.Problems,
			})
		case errors.As(err, &ce):
			writeJSON(w, http.StatusConflict, map[string]any{
				"error": "version_conflict", "expected": ce.Expected, "actual": ce.Actual,
				"layout": a.store.Get(),
			})
		default:
			writeError(w, http.StatusInternalServerError, err.Error())
		}
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (a *API) startRun(w http.ResponseWriter, r *http.Request) {
	run, err := a.orch.Start()
	if errors.Is(err, ErrRunActive) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusAccepted, run)
}

func (a *API) listRuns(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, a.orch.Runs())
}

func (a *API) getRun(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/runs/")
	run := a.orch.RunByID(id)
	if run == nil {
		writeError(w, http.StatusNotFound, "run not found")
		return
	}
	writeJSON(w, http.StatusOK, run)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
