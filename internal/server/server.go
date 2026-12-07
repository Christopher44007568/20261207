package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"hcdiff/internal/store"
)

// StageName labels every payload as belonging to the high-contrast diff
// stage, which keeps front/back reconciliation unambiguous.
const StageName = "high-contrast-diff"

const currentVersion = "v1"

// Server wires the store to versioned HTTP handlers.
type Server struct {
	Store *store.Store
	Mux   *http.ServeMux
}

// New builds the router. All high-contrast endpoints are version-scoped so
// the proxy can distinguish and return the right stage data per version.
func New(st *store.Store, webDir string) *Server {
	s := &Server{Store: st, Mux: http.NewServeMux()}

	s.Mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	s.Mux.HandleFunc("POST /api/{version}/highcontrast/imports", s.requireVersion(s.handleImport))
	s.Mux.HandleFunc("GET /api/{version}/highcontrast/imports", s.requireVersion(s.handleList))
	s.Mux.HandleFunc("GET /api/{version}/highcontrast/imports/{id}", s.requireVersion(s.handleGet))
	s.Mux.HandleFunc("PATCH /api/{version}/highcontrast/imports/{id}/hunks/{hid}", s.requireVersion(s.handleHandled))

	if webDir != "" {
		s.Mux.Handle("GET /", http.FileServer(http.Dir(webDir)))
	}
	return s
}

// requireVersion enforces Accept-Version / path version negotiation before
// the request reaches a handler.
func (s *Server) requireVersion(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		pathVersion := r.PathValue("version")
		headerVersion := strings.TrimPrefix(r.Header.Get("Accept-Version"), "v")
		if headerVersion != "" {
			headerVersion = "v" + headerVersion
		}
		queryVersion := r.URL.Query().Get("version")

		requested := pathVersion
		switch {
		case headerVersion != "":
			requested = headerVersion
		case queryVersion != "":
			requested = queryVersion
		}
		if requested != currentVersion {
			writeError(w, http.StatusBadRequest, "unsupported api version: "+requested)
			return
		}
		next(w, r)
	}
}

// envelope is the common response shape carrying reconciliation metadata.
type envelope struct {
	Stage          string `json:"stage"`
	APIVersion     string `json:"apiVersion"`
	Reused         bool   `json:"reused,omitempty"`
	Checksum       string `json:"checksum,omitempty"`
	UnhandledCount int    `json:"unhandledCount"`
	TotalHunks     int    `json:"totalHunks"`
	Data           any    `json:"data"`
}

func recordEnvelope(rec *store.Record) envelope {
	unhandled := 0
	for _, h := range rec.Hunks {
		if !h.Handled {
			unhandled++
		}
	}
	return envelope{
		Stage:          StageName,
		APIVersion:     currentVersion,
		Reused:         rec.Reused,
		Checksum:       rec.Checksum,
		UnhandledCount: unhandled,
		TotalHunks:     len(rec.Hunks),
		Data:           rec,
	}
}

func (s *Server) handleImport(w http.ResponseWriter, r *http.Request) {
	var req store.ImportRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json: "+err.Error())
		return
	}
	rec, reused, err := s.Store.Import(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	status := http.StatusCreated
	if reused {
		status = http.StatusOK
	}
	writeJSON(w, status, recordEnvelope(rec))
}

func (s *Server) handleList(w http.ResponseWriter, r *http.Request) {
	records := s.Store.List()
	items := make([]envelope, 0, len(records))
	unhandled := 0
	for _, rec := range records {
		items = append(items, recordEnvelope(rec))
		for _, h := range rec.Hunks {
			if !h.Handled {
				unhandled++
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"stage":          StageName,
		"apiVersion":     currentVersion,
		"unhandledCount": unhandled,
		"totalHunks":     len(items),
		"data":           items,
	})
}

func (s *Server) handleGet(w http.ResponseWriter, r *http.Request) {
	rec, ok := s.Store.Get(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "import not found")
		return
	}
	writeJSON(w, http.StatusOK, recordEnvelope(rec))
}

type handledPatch struct {
	Handled bool `json:"handled"`
}

func (s *Server) handleHandled(w http.ResponseWriter, r *http.Request) {
	var patch handledPatch
	if err := json.NewDecoder(r.Body).Decode(&patch); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json: "+err.Error())
		return
	}
	err := s.Store.SetHandled(r.PathValue("id"), r.PathValue("hid"), patch.Handled)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	rec, _ := s.Store.Get(r.PathValue("id"))
	writeJSON(w, http.StatusOK, recordEnvelope(rec))
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]any{
		"stage":      StageName,
		"apiVersion": currentVersion,
		"error":      msg,
	})
}
