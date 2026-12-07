// Package server exposes the guard engine over HTTP. The /api/test/* routes
// are the Go-implemented test endpoint: they return scenario records in call
// order with a cursor and allow switching scenarios. The /api/guard/* routes
// drive the real state machine that the web demo and the smoke verification
// script exercise.
package server

import (
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"strconv"
	"strings"

	"tableguard/internal/guard"
)

// Server bundles the engine, scenario player and HTTP mux.
type Server struct {
	Engine   *guard.Engine
	Player   *guard.ScriptPlayer
	Registry *guard.ScenarioRegistry
	Mux      *http.ServeMux
	WebFS    fs.FS
}

// New builds the routes and the logging handler.
func New(engine *guard.Engine, player *guard.ScriptPlayer, registry *guard.ScenarioRegistry, webFS fs.FS) *Server {
	s := &Server{Engine: engine, Player: player, Registry: registry, Mux: http.NewServeMux(), WebFS: webFS}
	s.routes()
	return s
}

// Handler returns the root HTTP handler with ordered-call logging.
func (s *Server) Handler() http.Handler { return s }

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	recorder := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
	s.Mux.ServeHTTP(recorder, r)
	if shouldLogCall(r) {
		s.Engine.Recorder().Add(guard.Record{
			Kind: "http", Action: "http.call", Method: r.Method, Path: r.URL.Path,
			Status: recorder.status, OK: recorder.status < 400,
		})
	}
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func shouldLogCall(r *http.Request) bool {
	if !strings.HasPrefix(r.URL.Path, "/api/") {
		return false
	}
	if r.Method == http.MethodGet {
		switch r.URL.Path {
		case "/api/health", "/api/records":
			return false
		}
	}
	return true
}

func (s *Server) routes() {
	mux := s.Mux
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/records", s.handleRecords)
	mux.HandleFunc("GET /api/guard/state", s.handleState)

	mux.HandleFunc("GET /api/scenarios", s.handleScenarioList)
	mux.HandleFunc("POST /api/scenario", s.handleScenarioSwitch)
	mux.HandleFunc("GET /api/test/records", s.handleTestRecords)
	mux.HandleFunc("POST /api/test/records/next", s.handleTestNext)

	mux.HandleFunc("POST /api/guard/position", s.handlePosition)
	mux.HandleFunc("POST /api/guard/scroll/begin", s.handleScrollBegin)
	mux.HandleFunc("POST /api/guard/scroll/sample", s.handleScrollSample)
	mux.HandleFunc("POST /api/guard/scroll/finish", s.handleScrollFinish)
	mux.HandleFunc("POST /api/guard/strict", s.handleStrict)
	mux.HandleFunc("POST /api/guard/rerun", s.handleRerun)
	mux.HandleFunc("POST /api/guard/result", s.handleResult)
	mux.HandleFunc("GET /api/guard/late", s.handleLate)

	mux.HandleFunc("GET /api/table/info", s.handleTableInfo)
	mux.HandleFunc("GET /api/table/rows", s.handleTableRows)
	mux.HandleFunc("POST /api/table/selection", s.handleSelection)

	mux.HandleFunc("POST /api/guard/tasks", s.handleTaskCreate)
	mux.HandleFunc("GET /api/guard/tasks", s.handleTaskList)
	mux.HandleFunc("GET /api/guard/tasks/{id}", s.handleTaskGet)
	mux.HandleFunc("GET /api/guard/tasks/{id}/staged", s.handleTaskStaged)
	mux.HandleFunc("POST /api/guard/tasks/{id}/advance", s.handleTaskAdvance)
	mux.HandleFunc("POST /api/guard/tasks/{id}/stage", s.handleTaskStage)
	mux.HandleFunc("POST /api/guard/tasks/{id}/cancel", s.handleTaskCancel)
	mux.HandleFunc("POST /api/guard/tasks/{id}/resume", s.handleTaskResume)

	if s.WebFS != nil {
		mux.Handle("GET /", http.FileServer(http.FS(s.WebFS)))
	} else {
		mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
			http.NotFound(w, r)
		})
	}
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Printf("write json: %v", err)
	}
}

func writeAPIError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"error": map[string]string{"code": code, "message": message}})
}

func decodeBody(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(dst); err != nil {
		writeAPIError(w, http.StatusBadRequest, "bad_json", err.Error())
		return false
	}
	return true
}

func mapEngineError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, guard.ErrTaskNotFound), errors.Is(err, guard.ErrScrollNotFound):
		writeAPIError(w, http.StatusNotFound, "not_found", err.Error())
	case errors.Is(err, guard.ErrBadSelection):
		writeAPIError(w, http.StatusBadRequest, "bad_selection", err.Error())
	case errors.Is(err, guard.ErrScrollSettled), errors.Is(err, guard.ErrTaskTerminal), errors.Is(err, guard.ErrTaskCanceledFlow), errors.Is(err, guard.ErrTaskNotCanceled):
		writeAPIError(w, http.StatusConflict, "state_conflict", err.Error())
	default:
		writeAPIError(w, http.StatusInternalServerError, "internal", err.Error())
	}
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "service": "tableguard", "feature": "大表格滚动性能守卫", "version": "1.0.0",
	})
}

func (s *Server) handleRecords(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	after, _ := strconv.ParseInt(query.Get("after"), 10, 64)
	limit, _ := strconv.Atoi(query.Get("limit"))
	records := s.Engine.Recorder().After(after, query.Get("kind"), query.Get("action"), limit)
	all := s.Engine.Recorder().Snapshot()
	nextSeq := int64(0)
	if len(all) > 0 {
		nextSeq = all[len(all)-1].Seq
	}
	writeJSON(w, http.StatusOK, map[string]any{"records": records, "nextSeq": nextSeq})
}

func (s *Server) handleState(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.Engine.State())
}

func (s *Server) handleScenarioList(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"scenarios": s.Registry.List()})
}

func (s *Server) handleScenarioSwitch(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	scenario, err := s.Player.Switch(req.Name)
	if err != nil {
		writeAPIError(w, http.StatusBadRequest, "unknown_scenario", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"scenario": scenario, "cursor": 0, "served": 0})
}

func (s *Server) handleTestRecords(w http.ResponseWriter, _ *http.Request) {
	scenario := s.Player.Current()
	writeJSON(w, http.StatusOK, map[string]any{
		"scenario": scenario, "cursor": s.Player.Cursor(), "records": scenario.Records,
	})
}

func (s *Server) handleTestNext(w http.ResponseWriter, _ *http.Request) {
	record, ok := s.Player.Next()
	var recordValue any = record
	if !ok {
		recordValue = nil
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"record": recordValue, "done": !ok, "cursor": s.Player.Cursor(),
	})
}

func (s *Server) handlePosition(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Anchor   guard.ScrollAnchor `json:"anchor"`
		Keyboard guard.KeyboardPos  `json:"keyboard"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	s.Engine.SetPosition(req.Anchor, req.Keyboard)
	writeJSON(w, http.StatusOK, s.Engine.State())
}

func (s *Server) handleScrollBegin(w http.ResponseWriter, r *http.Request) {
	var req guard.BeginScrollRequest
	if !decodeBody(w, r, &req) {
		return
	}
	writeJSON(w, http.StatusOK, s.Engine.BeginScroll(req))
}

func (s *Server) handleScrollSample(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ScrollID string `json:"scrollId"`
		guard.Sample
	}
	if !decodeBody(w, r, &req) {
		return
	}
	if err := s.Engine.AddSample(req.ScrollID, req.Sample); err != nil {
		mapEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "scrollId": req.ScrollID, "samples": "accepted"})
}

func (s *Server) handleScrollFinish(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ScrollID string `json:"scrollId"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	settlement, err := s.Engine.FinishScroll(req.ScrollID)
	if err != nil {
		mapEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, settlement)
}

func (s *Server) handleStrict(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Enabled bool `json:"enabled"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	writeJSON(w, http.StatusOK, s.Engine.SetStrict(req.Enabled))
}

func (s *Server) handleRerun(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Reason string `json:"reason"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	writeJSON(w, http.StatusOK, s.Engine.Rerun(req.Reason))
}

func (s *Server) handleResult(w http.ResponseWriter, r *http.Request) {
	var result guard.RunResult
	if !decodeBody(w, r, &result) {
		return
	}
	writeJSON(w, http.StatusOK, s.Engine.SubmitResult(result))
}

func (s *Server) handleLate(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"late": s.Engine.LateResults()})
}

func (s *Server) handleTableInfo(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.Engine.RowsInfo())
}

func (s *Server) handleTableRows(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	from, _ := strconv.Atoi(query.Get("from"))
	limit, _ := strconv.Atoi(query.Get("limit"))
	rows := s.Engine.Rows(from, limit)
	writeJSON(w, http.StatusOK, map[string]any{"from": from, "limit": limit, "rows": rows})
}

func (s *Server) handleSelection(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Indices []int `json:"indices"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	selection, err := s.Engine.SetSelection(req.Indices)
	if err != nil {
		mapEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"selection": selection})
}

func (s *Server) handleTaskCreate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Kind  string `json:"kind"`
		Total int    `json:"total"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	writeJSON(w, http.StatusCreated, s.Engine.CreateTask(req.Kind, req.Total))
}

func (s *Server) handleTaskList(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"tasks": s.Engine.ListTasks()})
}

func (s *Server) handleTaskGet(w http.ResponseWriter, r *http.Request) {
	task, err := s.Engine.GetTask(r.PathValue("id"))
	if err != nil {
		mapEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, task)
}

func (s *Server) handleTaskStaged(w http.ResponseWriter, r *http.Request) {
	task, err := s.Engine.GetTask(r.PathValue("id"))
	if err != nil {
		mapEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, guard.StagedViewOf(task))
}

func (s *Server) handleTaskAdvance(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Count int `json:"count"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	task, err := s.Engine.AdvanceTask(r.PathValue("id"), req.Count)
	if err != nil {
		mapEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, task)
}

func (s *Server) handleTaskStage(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Kind    string           `json:"kind"`
		Records []map[string]any `json:"records"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	task, err := s.Engine.StageTask(r.PathValue("id"), req.Kind, req.Records)
	if err != nil {
		mapEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, task)
}

func (s *Server) handleTaskCancel(w http.ResponseWriter, r *http.Request) {
	task, err := s.Engine.CancelTask(r.PathValue("id"))
	if err != nil {
		mapEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, task)
}

func (s *Server) handleTaskResume(w http.ResponseWriter, r *http.Request) {
	task, err := s.Engine.ResumeTask(r.PathValue("id"))
	if err != nil {
		mapEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, task)
}
