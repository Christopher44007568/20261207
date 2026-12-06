package server

import (
	"encoding/json"
	"errors"
	"net/http"

	"fluidlab/internal/fluid"
)

func (s *Server) getConfig(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	writeJSON(w, http.StatusOK, s.Fluid.Get(id))
}

func (s *Server) saveConfig(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var cfg fluid.Config
	if err := json.NewDecoder(r.Body).Decode(&cfg); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "request body is not valid JSON", nil)
		return
	}
	cfg.ExperimentID = id

	stored, err := s.Fluid.Save(cfg)
	var validationErr *fluid.ValidationError
	switch {
	case errors.As(err, &validationErr):
		// Illegal scale or 200% zoom overflow: the save is blocked.
		writeError(w, http.StatusUnprocessableEntity, "VALIDATION_FAILED",
			"configuration blocked by validation", validationErr.Violations)
		return
	case errors.Is(err, fluid.ErrRevisionConflict):
		var conflict *fluid.ConflictError
		if errors.As(err, &conflict) {
			writeError(w, http.StatusConflict, "REVISION_CONFLICT",
				"the configuration changed before your write", conflict)
			return
		}
		writeError(w, http.StatusConflict, "REVISION_CONFLICT",
			"the configuration changed before your write", nil)
		return
	case err != nil:
		writeError(w, http.StatusInternalServerError, "INTERNAL", err.Error(), nil)
		return
	}
	writeJSON(w, http.StatusOK, stored)
}

func (s *Server) resetConfig(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	// Only this experiment's override is removed; other experiments stay.
	writeJSON(w, http.StatusOK, s.Fluid.Reset(id))
}

func (s *Server) zoomChecks(w http.ResponseWriter, r *http.Request) {
	var cfg fluid.Config
	if err := json.NewDecoder(r.Body).Decode(&cfg); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "request body is not valid JSON", nil)
		return
	}
	if cfg.ExperimentID == "" {
		cfg.ExperimentID = r.PathValue("id")
	}
	checks := fluid.EvaluateZoom(cfg)
	blocked := false
	for _, z := range checks {
		if z.Overflow || z.LineTooLong || z.LineTooShort {
			blocked = true
			break
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"checks":  checks,
		"blocked": blocked,
	})
}
