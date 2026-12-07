package arbapi

import (
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"time"
)

// Server bundles the service with its HTTP routes and static panel assets.
type Server struct {
	svc    *Service
	webDir string
	mux    *http.ServeMux
	now    func() time.Time
}

// NewServer builds the HTTP handler. webDir may be empty (API-only mode).
func NewServer(svc *Service, webDir string) http.Handler {
	s := &Server{svc: svc, webDir: webDir, mux: http.NewServeMux(), now: time.Now}
	s.routes()
	return s.logging(s.cors(s.mux))
}

func (s *Server) routes() {
	s.mux.HandleFunc("GET /healthz", s.handleHealth)
	s.mux.HandleFunc("GET /health", s.handleHealth)

	s.mux.HandleFunc("POST /api/ops/execute", s.handleExecute)
	s.mux.HandleFunc("GET /api/ops", s.handleListOps)
	s.mux.HandleFunc("GET /api/ops/{id}", s.handleGetOp)
	s.mux.HandleFunc("POST /api/ops/{id}/cancel", s.handleCancelOp)

	s.mux.HandleFunc("GET /api/targets", s.handleTargets)
	s.mux.HandleFunc("GET /api/faults", s.handleGetFaults)
	s.mux.HandleFunc("POST /api/faults", s.handleSetFaults)

	s.mux.HandleFunc("POST /api/identities/heartbeat", s.handleIdentityHeartbeat)
	s.mux.HandleFunc("POST /api/identities/release", s.handleIdentityRelease)
	s.mux.HandleFunc("GET /api/identities", s.handleIdentities)

	if s.webDir != "" {
		fileServer := http.FileServer(http.Dir(s.webDir))
		s.mux.Handle("GET /", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/api/") {
				writeJSON(w, http.StatusNotFound, Envelope{OK: false, Version: ProtocolVersion, Kind: KindError, ServerTS: s.now().UTC(), Error: &ErrorBody{Code: CodeNotFound, Message: "unknown api route: " + r.URL.Path}})
				return
			}
			fileServer.ServeHTTP(w, r)
		}))
	}
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"service": "localdb-arbitration",
		"version": ProtocolVersion,
		"time":    s.now().UTC(),
	})
}

func (s *Server) handleExecute(w http.ResponseWriter, r *http.Request) {
	var req OpRequest
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, Envelope{OK: false, Version: ProtocolVersion, Kind: KindError, ServerTS: s.now().UTC(), Error: &ErrorBody{Code: CodeBadRequest, Message: "invalid JSON: " + err.Error()}})
		return
	}
	env := s.svc.Execute(r.Context(), req)
	status := http.StatusOK
	if !env.OK && env.Kind == KindError && env.Error != nil && env.Error.Code == CodeBadRequest {
		status = http.StatusBadRequest
	}
	if env.Kind == KindCanceled {
		status = http.StatusAccepted
	}
	writeJSON(w, status, env)
}

func (s *Server) handleListOps(w http.ResponseWriter, r *http.Request) {
	ops := s.svc.ListOps(100)
	writeJSON(w, http.StatusOK, Envelope{
		OK: true, Version: ProtocolVersion, Kind: KindOps, ServerTS: s.now().UTC(),
		Payload: mustJSON(map[string]any{"operations": ops, "count": len(ops)}),
	})
}

func (s *Server) handleGetOp(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	op, ok := s.svc.GetOp(id)
	if !ok {
		writeJSON(w, http.StatusNotFound, Envelope{OK: false, Version: ProtocolVersion, Kind: KindError, ServerTS: s.now().UTC(), OpID: id, Error: &ErrorBody{Code: CodeNotFound, Message: "op not found: " + id}})
		return
	}
	writeJSON(w, http.StatusOK, Envelope{OK: true, Version: ProtocolVersion, Kind: KindOpStatus, OpID: op.ID, RequestID: op.RequestID, RequestVersion: op.RequestVersion, ServerTS: s.now().UTC(), Payload: mustJSON(op)})
}

func (s *Server) handleCancelOp(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	op, ok := s.svc.Cancel(id)
	if !ok {
		writeJSON(w, http.StatusNotFound, Envelope{OK: false, Version: ProtocolVersion, Kind: KindError, ServerTS: s.now().UTC(), OpID: id, Error: &ErrorBody{Code: CodeNotFound, Message: "op not found: " + id}})
		return
	}
	writeJSON(w, http.StatusOK, Envelope{OK: true, Version: ProtocolVersion, Kind: KindCancelAck, OpID: op.ID, RequestID: op.RequestID, RequestVersion: op.RequestVersion, ServerTS: s.now().UTC(), Payload: mustJSON(map[string]any{"opId": op.ID, "status": op.Status})})
}

func (s *Server) handleTargets(w http.ResponseWriter, r *http.Request) {
	views := s.svc.Targets()
	writeJSON(w, http.StatusOK, Envelope{
		OK: true, Version: ProtocolVersion, Kind: KindTargets, ServerTS: s.now().UTC(),
		Payload: mustJSON(map[string]any{"targets": views, "faults": s.svc.FaultMap()}),
	})
}

func (s *Server) handleGetFaults(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, Envelope{OK: true, Version: ProtocolVersion, Kind: KindFaults, ServerTS: s.now().UTC(), Payload: mustJSON(s.svc.FaultMap())})
}

func (s *Server) handleSetFaults(w http.ResponseWriter, r *http.Request) {
	var u FaultUpdate
	if err := json.NewDecoder(r.Body).Decode(&u); err != nil {
		writeJSON(w, http.StatusBadRequest, Envelope{OK: false, Version: ProtocolVersion, Kind: KindError, ServerTS: s.now().UTC(), Error: &ErrorBody{Code: CodeBadRequest, Message: "invalid JSON: " + err.Error()}})
		return
	}
	faults := s.svc.SetFaults(u)
	writeJSON(w, http.StatusOK, Envelope{OK: true, Version: ProtocolVersion, Kind: KindFaults, ServerTS: s.now().UTC(), Payload: mustJSON(faults)})
}

func (s *Server) handleIdentityHeartbeat(w http.ResponseWriter, r *http.Request) {
	var h IdentityHeartbeat
	if err := json.NewDecoder(r.Body).Decode(&h); err != nil || strings.TrimSpace(h.TabID) == "" {
		writeJSON(w, http.StatusBadRequest, Envelope{OK: false, Version: ProtocolVersion, Kind: KindError, ServerTS: s.now().UTC(), Error: &ErrorBody{Code: CodeBadRequest, Message: "tabId is required"}})
		return
	}
	id := s.svc.HeartbeatIdentity(h)
	writeJSON(w, http.StatusOK, Envelope{OK: true, Version: ProtocolVersion, Kind: KindIdentities, ServerTS: s.now().UTC(), Payload: mustJSON(id)})
}

func (s *Server) handleIdentityRelease(w http.ResponseWriter, r *http.Request) {
	var h IdentityHeartbeat
	// sendBeacon may send no content-type or an empty body; tolerate empty.
	_ = json.NewDecoder(r.Body).Decode(&h)
	tabID := strings.TrimSpace(h.TabID)
	if tabID == "" {
		tabID = r.URL.Query().Get("tabId")
	}
	if tabID == "" {
		writeJSON(w, http.StatusBadRequest, Envelope{OK: false, Version: ProtocolVersion, Kind: KindError, ServerTS: s.now().UTC(), Error: &ErrorBody{Code: CodeBadRequest, Message: "tabId is required"}})
		return
	}
	id := s.svc.ReleaseIdentity(tabID)
	writeJSON(w, http.StatusOK, Envelope{OK: true, Version: ProtocolVersion, Kind: KindIdentities, ServerTS: s.now().UTC(), Payload: mustJSON(id)})
}

func (s *Server) handleIdentities(w http.ResponseWriter, r *http.Request) {
	ids := s.svc.Identities(8 * time.Second)
	writeJSON(w, http.StatusOK, Envelope{OK: true, Version: ProtocolVersion, Kind: KindIdentities, ServerTS: s.now().UTC(), Payload: mustJSON(map[string]any{"identities": ids})})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (s *Server) logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rw := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rw, r)
		if strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/" {
			log.Printf("%s %s -> %d (%s)", r.Method, r.URL.RequestURI(), rw.status, time.Since(start).Round(time.Millisecond))
		}
	})
}

func (s *Server) cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Client-Tab")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}
