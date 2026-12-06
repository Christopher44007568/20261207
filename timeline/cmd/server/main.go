package main

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"timeline/internal/session"
	"timeline/internal/timeline"
)

type server struct {
	store    *timeline.Store
	sessions *session.Manager
	def      timeline.Window
	mux      *http.ServeMux
}

func main() {
	seed := timeline.SeedEvents()
	store := timeline.NewStore(seed)
	srv := &server{
		store:    store,
		sessions: session.NewManager(store),
		def:      timeline.DefaultWindow(),
		mux:      http.NewServeMux(),
	}
	srv.routes()

	addr := ":8080"
	if port := os.Getenv("PORT"); port != "" {
		addr = ":" + port
	}
	log.Printf("timeline server listening on %s", addr)
	if err := http.ListenAndServe(addr, srv.mux); err != nil {
		log.Fatal(err)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func csv(v string) []string {
	if strings.TrimSpace(v) == "" {
		return nil
	}
	parts := strings.Split(v, ",")
	out := parts[:0]
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

func (s *server) routes() {
	s.mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, 200, map[string]string{"status": "ok"})
	})
	s.mux.HandleFunc("GET /api/facets", s.handleFacets)
	s.mux.HandleFunc("GET /api/viewport", s.handleViewport)
	s.mux.HandleFunc("GET /api/events/{id}", s.handleEventDetail)
	s.mux.HandleFunc("PUT /api/events/{id}", s.handleEventUpsert)
	s.mux.HandleFunc("POST /api/sessions", s.handleSessionOpen)
	s.mux.HandleFunc("GET /api/sessions/{id}", s.handleSessionGet)
	s.mux.HandleFunc("POST /api/sessions/{id}/writeback", s.handleWriteback)
	s.mux.HandleFunc("POST /api/sessions/{id}/confirm", s.handleConfirm)
	s.mux.HandleFunc("DELETE /api/sessions/{id}", s.handleClose)
	s.mux.Handle("/", http.FileServer(http.Dir(webDir())))
}

// webDir 优先使用环境变量 TIMELINE_WEB，其次在可执行文件同级、
// 当前工作目录下查找 web，保证从任意目录启动都能提供前端资源。
func webDir() string {
	if dir := os.Getenv("TIMELINE_WEB"); dir != "" {
		return dir
	}
	candidates := []string{}
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), "web"))
	}
	candidates = append(candidates, "web", "./web")
	for _, dir := range candidates {
		if info, err := os.Stat(filepath.Join(dir, "index.html")); err == nil && !info.IsDir() {
			return dir
		}
	}
	return "web"
}

func (s *server) handleFacets(w http.ResponseWriter, _ *http.Request) {
	kinds, statuses, owners := timeline.Facets(s.store.Snapshot())
	writeJSON(w, 200, map[string]any{"kinds": kinds, "statuses": statuses, "owners": owners})
}

func (s *server) handleViewport(w http.ResponseWriter, r *http.Request) {
	q := timeline.Query{
		Kinds:    csv(r.URL.Query().Get("kinds")),
		Statuses: csv(r.URL.Query().Get("statuses")),
		Owner:    r.URL.Query().Get("owner"),
	}
	start, err1 := strconv.ParseInt(r.URL.Query().Get("windowStart"), 10, 64)
	end, err2 := strconv.ParseInt(r.URL.Query().Get("windowEnd"), 10, 64)
	if err1 != nil || err2 != nil {
		q.WindowStart = s.def.Start.UnixMilli()
		q.WindowEnd = s.def.End.UnixMilli()
	} else {
		q.WindowStart, q.WindowEnd = start, end
	}
	writeJSON(w, 200, s.store.Viewport(q, s.def))
}

func (s *server) handleEventDetail(w http.ResponseWriter, r *http.Request) {
	ev, ok := s.store.Get(r.PathValue("id"))
	if !ok {
		writeErr(w, 404, "event not found")
		return
	}
	writeJSON(w, 200, ev)
}

type upsertRequest struct {
	Title   string `json:"title"`
	Owner   string `json:"owner"`
	Kind    string `json:"kind"`
	Status  string `json:"status"`
	StartAt int64  `json:"startAt"`
	EndAt   int64  `json:"endAt"`
	Detail  string `json:"detail"`
}

func (s *server) handleEventUpsert(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var req upsertRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, 400, "invalid body: "+err.Error())
		return
	}
	existing, _ := s.store.Get(id)
	ev := timeline.Event{
		ID:        id,
		Title:     req.Title,
		Owner:     req.Owner,
		Kind:      req.Kind,
		Status:    req.Status,
		StartAt:   time.UnixMilli(req.StartAt),
		EndAt:     time.UnixMilli(req.EndAt),
		UpdatedAt: time.Now(),
		Detail:    req.Detail,
	}
	if ev.Title == "" {
		ev.Title = existing.Title
	}
	saved := s.store.Upsert(ev)
	writeJSON(w, 200, map[string]any{"event": saved, "revision": s.store.Revision()})
}

type openRequest struct {
	Entry string         `json:"entry"`
	Query timeline.Query `json:"query"`
}

func (s *server) handleSessionOpen(w http.ResponseWriter, r *http.Request) {
	var req openRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, 400, "invalid body: "+err.Error())
		return
	}
	if strings.TrimSpace(req.Entry) == "" {
		req.Entry = "default"
	}
	sess := s.sessions.Open(req.Entry, req.Query)
	writeJSON(w, 201, map[string]any{"sessionId": sess.ID, "status": sess.Status, "entry": sess.Entry})
}

func sessJSON(sess *session.Session) map[string]any {
	out := map[string]any{
		"sessionId": sess.ID,
		"entry":     sess.Entry,
		"status":    sess.Status,
		"createdAt": sess.CreatedAt.UnixMilli(),
	}
	if !sess.WriteAt.IsZero() {
		out["writebackAt"] = sess.WriteAt.UnixMilli()
	}
	if !sess.ConfirmAt.IsZero() {
		out["confirmedAt"] = sess.ConfirmAt.UnixMilli()
	}
	return out
}

func (s *server) handleSessionGet(w http.ResponseWriter, r *http.Request) {
	sess, err := s.sessions.Get(r.PathValue("id"))
	if errors.Is(err, session.ErrNotFound) {
		writeErr(w, 404, err.Error())
		return
	}
	writeJSON(w, 200, sessJSON(sess))
}

func (s *server) handleWriteback(w http.ResponseWriter, r *http.Request) {
	sess, err := s.sessions.Get(r.PathValue("id"))
	if errors.Is(err, session.ErrNotFound) {
		writeErr(w, 404, err.Error())
		return
	}
	var ev timeline.Event
	if err := json.NewDecoder(r.Body).Decode(&ev); err != nil {
		writeErr(w, 400, "invalid body: "+err.Error())
		return
	}
	if strings.TrimSpace(ev.ID) == "" {
		writeErr(w, 400, "event id is required in body; session id and event id are separate")
		return
	}
	updated, err := s.sessions.Writeback(sess.ID, ev)
	if err != nil {
		writeErr(w, 409, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{
		"session": sessJSON(updated),
		"note":    "writeback stored; session stays writeback_pending until user confirms",
	})
}

func (s *server) handleConfirm(w http.ResponseWriter, r *http.Request) {
	sess, err := s.sessions.Confirm(r.PathValue("id"))
	if err != nil {
		writeErr(w, 409, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"session": sessJSON(sess), "note": "user confirmed; session marked success"})
}

func (s *server) handleClose(w http.ResponseWriter, r *http.Request) {
	if err := s.sessions.Close(r.PathValue("id")); err != nil {
		writeErr(w, 404, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"status": "closed", "note": "session-scoped resources released"})
}
