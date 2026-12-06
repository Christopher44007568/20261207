package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"themedev/internal/theme"
)

type Handler struct {
	store *Store
	mux   http.Handler
}

func New(store *Store) *Handler {
	h := &Handler{store: store}
	h.mux = h.Routes()
	return h
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.mux.ServeHTTP(w, r)
}

// Routes mounts the documented JSON endpoints and the static web assets.
func (h *Handler) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/theme", h.getTheme)
	mux.HandleFunc("GET /api/theme/css", h.getCSS)
	mux.HandleFunc("POST /api/theme/validate", h.validateTheme)
	mux.HandleFunc("POST /api/theme/import", h.importTheme)
	mux.HandleFunc("GET /api/presets/{name}", h.getPreset)
	mux.HandleFunc("POST /api/save", h.saveTheme)
	mux.Handle("/", http.FileServer(http.FS(staticFileSystem())))
	return mux
}

func (h *Handler) getTheme(w http.ResponseWriter, r *http.Request) {
	writeEnvelope(w, http.StatusOK, Envelope{
		OK:        true,
		RequestID: r.URL.Query().Get("requestId"),
		Data:      themeData{Theme: h.store.Current(), Valid: true},
	})
}

func (h *Handler) getCSS(w http.ResponseWriter, r *http.Request) {
	merged := h.store.Current()
	writeEnvelope(w, http.StatusOK, Envelope{
		OK:        true,
		RequestID: r.URL.Query().Get("requestId"),
		Data:      cssData{Theme: merged, CSS: theme.Stylesheet(merged)},
	})
}

func (h *Handler) validateTheme(w http.ResponseWriter, r *http.Request) {
	var req importRequest
	if !decode(w, r, &req) {
		return
	}
	issues := theme.Validate(req.Theme)
	writeEnvelope(w, http.StatusOK, Envelope{
		OK:        true,
		RequestID: req.RequestID,
		Data:      map[string]any{"valid": len(issues) == 0, "issues": issues},
	})
}

// importTheme only commits valid themes. On any failure the stored theme is
// untouched and the response carries ok:false plus the validation issues.
func (h *Handler) importTheme(w http.ResponseWriter, r *http.Request) {
	var req importRequest
	if !decode(w, r, &req) {
		return
	}
	previous := h.store.Current()
	if issues := h.store.Replace(req.Theme); len(issues) != 0 {
		writeEnvelope(w, http.StatusUnprocessableEntity, Envelope{
			OK:        false,
			RequestID: req.RequestID,
			Error:     "validation_failed",
			Message:   "import rejected; the previous theme remains active",
			Issues:    issues,
			Data:      themeData{Theme: previous, Valid: false},
		})
		return
	}
	writeEnvelope(w, http.StatusOK, Envelope{
		OK:        true,
		RequestID: req.RequestID,
		Data:      themeData{Theme: h.store.Current(), Valid: true},
	})
}

func (h *Handler) getPreset(w http.ResponseWriter, r *http.Request) {
	preset, ok := PresetTheme(r.PathValue("name"))
	if !ok {
		writeEnvelope(w, http.StatusNotFound, Envelope{
			OK:        false,
			RequestID: r.URL.Query().Get("requestId"),
			Error:     "preset_not_found",
			Message:   "unknown preset name",
		})
		return
	}
	writeEnvelope(w, http.StatusOK, Envelope{
		OK:        true,
		RequestID: r.URL.Query().Get("requestId"),
		Data:      themeData{Theme: preset, Valid: len(theme.Validate(preset)) == 0},
	})
}

// saveTheme simulates a remote persist. It blocks until the work finishes or
// the request context is cancelled. Each request carries its own context, so
// cancelling one save never disturbs an independent concurrent save.
func (h *Handler) saveTheme(w http.ResponseWriter, r *http.Request) {
	var req saveRequest
	if !decode(w, r, &req) {
		return
	}
	if issues := theme.Validate(req.Theme); len(issues) != 0 {
		writeEnvelope(w, http.StatusUnprocessableEntity, Envelope{
			OK:        false,
			RequestID: req.RequestID,
			Error:     "validation_failed",
			Message:   "save rejected; validation issues must be fixed first",
			Issues:    issues,
		})
		return
	}

	err := simulateSave(r.Context(), req.Fail)
	switch {
	case errors.Is(err, context.Canceled):
		writeEnvelope(w, http.StatusOK, Envelope{
			OK:        false,
			Cancelled: true,
			RequestID: req.RequestID,
			Error:     "cancelled",
			Message:   "save cancelled before completion; no success was recorded",
		})
	case err != nil:
		writeEnvelope(w, http.StatusBadGateway, Envelope{
			OK:        false,
			RequestID: req.RequestID,
			Error:     "save_failed",
			Message:   "remote save returned a failure receipt",
		})
	default:
		writeEnvelope(w, http.StatusOK, Envelope{
			OK:        true,
			RequestID: req.RequestID,
			Data:      map[string]any{"saved": true, "theme": req.Theme},
		})
	}
}

// simulateSave performs cancellable, per-request work. The ticker belongs to
// this request alone, and ctx.Done() guarantees a cancelled caller exits before
// the success branch can run.
func simulateSave(ctx context.Context, forceFail bool) error {
	ticker := time.NewTicker(120 * time.Millisecond)
	defer ticker.Stop()
	for step := 0; step < 3; step++ {
		select {
		case <-ctx.Done():
			return context.Canceled
		case <-ticker.C:
		}
	}
	if forceFail {
		return errors.New("remote rejected the theme")
	}
	return nil
}

func decode(w http.ResponseWriter, r *http.Request, into any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(into); err != nil {
		writeEnvelope(w, http.StatusBadRequest, Envelope{
			OK:      false,
			Error:   "bad_request",
			Message: "request body must be valid JSON matching the documented schema",
		})
		return false
	}
	return true
}

func writeEnvelope(w http.ResponseWriter, status int, env Envelope) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(env)
}
