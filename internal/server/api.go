package server

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"slot-bubble-debugger/internal/ingest"
	"slot-bubble-debugger/internal/store"
	"slot-bubble-debugger/internal/version"
)

type importResponse struct {
	Import       *store.ImportRecord `json:"import"`
	Bundle       map[string]any      `json:"bundle"`
	VersionCheck version.Report      `json:"versionCheck"`
}

func (s *Server) handleImport(w http.ResponseWriter, r *http.Request) {
	raw, err := readRawBody(w, r, 2<<20)
	if err != nil {
		return
	}
	res, err := ingest.Normalize(raw)
	if err != nil {
		status := http.StatusBadRequest
		code := "invalid_bundle"
		if errors.Is(err, ingest.ErrUnsupportedVersion) {
			status = http.StatusUnprocessableEntity
			code = "version_mismatch"
		}
		writeError(w, status, code, err.Error())
		return
	}
	bundleRaw, _ := json.Marshal(res.Bundle)
	rec := &store.ImportRecord{
		FileName:      r.Header.Get("X-Import-Name"),
		SourceVersion: res.SourceVersion,
		VersionCheck:  res.VersionCheck,
		Migrated:      res.VersionCheck.Migrated,
		Bundle:        bundleRaw,
	}
	if err := s.store.AddImport(rec); err != nil {
		writeError(w, http.StatusInternalServerError, "store_error", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, importResponse{Import: rec, Bundle: res.Bundle, VersionCheck: res.VersionCheck})
}

func (s *Server) handleListImports(w http.ResponseWriter, r *http.Request) {
	snap := s.store.Snapshot()
	type summary struct {
		ImportID      string         `json:"importId"`
		FileName      string         `json:"fileName,omitempty"`
		SourceVersion int            `json:"sourceVersion"`
		VersionCheck  version.Report `json:"versionCheck"`
		Migrated      bool           `json:"migrated"`
		CreatedAt     time.Time      `json:"createdAt"`
	}
	out := make([]summary, 0, len(snap.Imports))
	for _, rec := range snap.Imports {
		out = append(out, summary{rec.ImportID, rec.FileName, rec.SourceVersion, rec.VersionCheck, rec.Migrated, rec.CreatedAt})
	}
	writeJSON(w, http.StatusOK, map[string]any{"imports": out})
}

func (s *Server) handleGetImport(w http.ResponseWriter, r *http.Request) {
	rec, err := s.store.GetImport(r.PathValue("id"))
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "导入记录不存在")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "store_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"import": rec})
}

type createTaskRequest struct {
	Title   string          `json:"title"`
	Session json.RawMessage `json:"session"`
}

func (s *Server) handleCreateTask(w http.ResponseWriter, r *http.Request) {
	var req createTaskRequest
	if !decodeBody(w, r, &req, 4<<20) {
		return
	}
	now := time.Now().UTC()
	no, err := s.store.NextTaskNo(now)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "store_error", err.Error())
		return
	}
	task := &store.TaskRecord{
		TaskNo:        no,
		Kind:          "live-capture",
		Title:         req.Title,
		SchemaVersion: version.Current,
		Status:        "ready",
		CreatedAt:     now,
	}
	if len(req.Session) > 0 {
		res, err := ingest.Normalize(req.Session)
		if err != nil {
			writeError(w, http.StatusUnprocessableEntity, "version_mismatch", err.Error())
			return
		}
		task.Session, _ = json.Marshal(res.Bundle)
		vc := res.VersionCheck
		task.VersionCheck = &vc
		task.SchemaVersion = version.Current
	}
	if err := s.store.CreateTask(task); err != nil {
		writeError(w, http.StatusInternalServerError, "store_error", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"task": task})
}

func (s *Server) handleListTasks(w http.ResponseWriter, r *http.Request) {
	snap := s.store.Snapshot()
	type summary struct {
		TaskNo        string          `json:"taskNo"`
		Kind          string          `json:"kind"`
		Title         string          `json:"title,omitempty"`
		SourceTaskNo  string          `json:"sourceTaskNo,omitempty"`
		ImportID      string          `json:"importId,omitempty"`
		SchemaVersion int             `json:"schemaVersion"`
		Status        string          `json:"status"`
		CreatedAt     time.Time       `json:"createdAt"`
		RunCount      int             `json:"runCount"`
		VersionCheck  *version.Report `json:"versionCheck,omitempty"`
	}
	out := make([]summary, 0, len(snap.Tasks))
	for _, t := range snap.Tasks {
		out = append(out, summary{t.TaskNo, t.Kind, t.Title, t.SourceTaskNo, t.ImportID, t.SchemaVersion, t.Status, t.CreatedAt, len(t.Runs), t.VersionCheck})
	}
	writeJSON(w, http.StatusOK, map[string]any{"tasks": out})
}

func (s *Server) handleGetTask(w http.ResponseWriter, r *http.Request) {
	task, err := s.store.GetTask(r.PathValue("taskNo"))
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "任务不存在")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "store_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"task": task})
}

type prepareRerunRequest struct {
	ImportID     string          `json:"importId"`
	SourceTaskNo string          `json:"sourceTaskNo"`
	Title        string          `json:"title"`
	Bundle       json.RawMessage `json:"bundle"`
}

// handlePrepareRerun is the mandatory gate for rerunning imported/old data:
// it first resolves and re-checks the bundle version, and only then allocates
// a brand-new task number. The browser starts the replay only after this
// endpoint returns successfully.
func (s *Server) handlePrepareRerun(w http.ResponseWriter, r *http.Request) {
	var req prepareRerunRequest
	if !decodeBody(w, r, &req, 4<<20) {
		return
	}
	var raw []byte
	sourceTaskNo := req.SourceTaskNo
	importID := req.ImportID
	var importRec *store.ImportRecord
	var sourceTask *store.TaskRecord

	switch {
	case req.ImportID != "":
		rec, err := s.store.GetImport(req.ImportID)
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "not_found", "导入记录不存在: "+req.ImportID)
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "store_error", err.Error())
			return
		}
		importRec = rec
		raw = rec.Bundle
		if sourceTaskNo == "" {
			sourceTaskNo = bundleString(rec.Bundle, "sourceTaskNo")
		}
	case req.SourceTaskNo != "":
		task, err := s.store.GetTask(req.SourceTaskNo)
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "not_found", "源任务不存在: "+req.SourceTaskNo)
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "store_error", err.Error())
			return
		}
		sourceTask = task
		if len(task.Session) == 0 {
			writeError(w, http.StatusConflict, "no_session", "源任务没有可重跑的调试数据")
			return
		}
		raw = task.Session
		if importID == "" {
			importID = task.ImportID
		}
	case len(req.Bundle) > 0:
		raw = req.Bundle
	default:
		writeError(w, http.StatusBadRequest, "missing_source", "需要 importId、sourceTaskNo 或 bundle 之一")
		return
	}

	// Version verification happens BEFORE allocating the new task number.
	res, err := ingest.Normalize(raw)
	if err != nil {
		status := http.StatusBadRequest
		code := "invalid_bundle"
		if errors.Is(err, ingest.ErrUnsupportedVersion) {
			status = http.StatusUnprocessableEntity
			code = "version_mismatch"
		}
		writeError(w, status, code, "重跑前版本核对失败："+err.Error())
		return
	}
	if sourceTaskNo == "" {
		sourceTaskNo = bundleString(mustMarshal(res.Bundle), "sourceTaskNo")
	}

	now := time.Now().UTC()
	taskNo, err := s.store.NextTaskNo(now)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "store_error", err.Error())
		return
	}
	bundleRaw, _ := json.Marshal(res.Bundle)
	// The stored bundle is already normalized to v2; the gate report must
	// still describe the ORIGINAL old-data comparison (e.g. v1 -> v2) recorded
	// at import time. Normalize above re-validates the payload before the
	// new task number is allocated.
	check := res.VersionCheck
	switch {
	case importRec != nil:
		check = version.Check(importRec.SourceVersion, version.Current, importRec.Migrated)
	case sourceTask != nil && sourceTask.VersionCheck != nil && sourceTask.VersionCheck.From != version.Current:
		check = *sourceTask.VersionCheck
	}
	title := req.Title
	if title == "" {
		title = "旧数据重跑（版本核对 " + check.FromLabel + "→" + check.ToLabel + "）"
	}
	task := &store.TaskRecord{
		TaskNo:        taskNo,
		Kind:          "rerun",
		Title:         title,
		SourceTaskNo:  sourceTaskNo,
		ImportID:      importID,
		SchemaVersion: version.Current,
		VersionCheck:  &check,
		Status:        "ready",
		CreatedAt:     now,
		Session:       bundleRaw,
	}
	if err := s.store.CreateTask(task); err != nil {
		writeError(w, http.StatusInternalServerError, "store_error", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"task":         task,
		"taskNo":       taskNo,
		"versionCheck": check,
		"bundle":       res.Bundle,
		"gate":         "new_task_number_and_version_verified",
	})
}

type addRunRequest struct {
	Replay struct {
		Order    []string        `json:"order"`
		Steps    int             `json:"steps"`
		Executed int             `json:"executed"`
		Skipped  int             `json:"skipped"`
		Summary  string          `json:"summary"`
		Result   json.RawMessage `json:"result"`
	} `json:"replay"`
}

func (s *Server) handleAddRun(w http.ResponseWriter, r *http.Request) {
	var req addRunRequest
	if !decodeBody(w, r, &req, 2<<20) {
		return
	}
	run, err := s.store.AddRun(r.PathValue("taskNo"), store.RunRecord{
		ReplayOrder: req.Replay.Order,
		Steps:       req.Replay.Steps,
		Executed:    req.Replay.Executed,
		Skipped:     req.Replay.Skipped,
		Summary:     req.Replay.Summary,
		Result:      req.Replay.Result,
	})
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "任务不存在")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "store_error", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"run": run})
}

type recordRef struct {
	ImportID string          `json:"importId"`
	TaskNo   string          `json:"taskNo"`
	Bundle   json.RawMessage `json:"bundle"`
}

type compareRequest struct {
	A recordRef `json:"a"`
	B recordRef `json:"b"`
}

// handleCompareRecords compares two stored records or inline bundles by schema
// version and structural shape (path/listener/trace counts).
func (s *Server) handleCompareRecords(w http.ResponseWriter, r *http.Request) {
	var req compareRequest
	if !decodeBody(w, r, &req, 4<<20) {
		return
	}
	sa, err := s.summarizeRef(req.A)
	if err != nil {
		writeError(w, http.StatusBadRequest, "compare_failed", "A: "+err.Error())
		return
	}
	sb, err := s.summarizeRef(req.B)
	if err != nil {
		writeError(w, http.StatusBadRequest, "compare_failed", "B: "+err.Error())
		return
	}
	relation := "same"
	switch version.Compare(itoa(sa.SchemaVersion), itoa(sb.SchemaVersion)) {
	case -1:
		relation = "a_older_than_b"
	case 1:
		relation = "a_newer_than_b"
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"a": sa, "b": sb, "versionRelation": relation,
		"structureDiff": map[string]int{
			"pathDelta":     sa.PathCount - sb.PathCount,
			"listenerDelta": sa.ListenerCount - sb.ListenerCount,
			"traceDelta":    sa.TraceCount - sb.TraceCount,
		},
	})
}

type recordSummary struct {
	Ref           string `json:"ref"`
	SchemaVersion int    `json:"schemaVersion"`
	SourceVersion int    `json:"sourceVersion,omitempty"`
	EventType     string `json:"eventType,omitempty"`
	PathCount     int    `json:"pathCount"`
	ListenerCount int    `json:"listenerCount"`
	TraceCount    int    `json:"traceCount"`
	TaskNo        string `json:"taskNo,omitempty"`
	ImportID      string `json:"importId,omitempty"`
	Title         string `json:"title,omitempty"`
}

func (s *Server) summarizeRef(ref recordRef) (recordSummary, error) {
	var raw []byte
	summary := recordSummary{}
	switch {
	case ref.ImportID != "":
		rec, err := s.store.GetImport(ref.ImportID)
		if err != nil {
			return summary, err
		}
		raw = rec.Bundle
		summary.ImportID = rec.ImportID
		summary.SourceVersion = rec.SourceVersion
		summary.Ref = "import:" + rec.ImportID
	case ref.TaskNo != "":
		task, err := s.store.GetTask(ref.TaskNo)
		if err != nil {
			return summary, err
		}
		raw = task.Session
		summary.TaskNo = task.TaskNo
		summary.Title = task.Title
		summary.Ref = "task:" + task.TaskNo
	case len(ref.Bundle) > 0:
		raw = ref.Bundle
		summary.Ref = "inline-bundle"
	default:
		return summary, errors.New("ref 需要 importId/taskNo/bundle")
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return summary, err
	}
	summary.SchemaVersion = intFromAny(doc["schemaVersion"])
	if summary.SchemaVersion == 0 {
		summary.SchemaVersion = intFromAny(doc["version"])
	}
	if ev, ok := doc["event"].(map[string]any); ok {
		summary.EventType, _ = ev["type"].(string)
	}
	summary.PathCount = lenAny(doc["path"])
	if summary.PathCount == 0 {
		summary.PathCount = lenAny(doc["nodes"])
	}
	summary.ListenerCount = lenAny(doc["listeners"])
	summary.TraceCount = lenAny(doc["trace"])
	return summary, nil
}

func (s *Server) handleState(w http.ResponseWriter, r *http.Request) {
	snap := s.store.Snapshot()
	writeJSON(w, http.StatusOK, map[string]any{
		"service": map[string]any{
			"ok": true, "localOnly": true, "listenAddr": s.addr,
			"schemaVersion": version.Current, "supported": version.Supported,
		},
		"version": map[string]any{"current": version.Current, "legacy": version.Legacy, "supported": version.Supported},
		"tasks":   snap.Tasks,
		"imports": snap.Imports,
	})
}

func readRawBody(w http.ResponseWriter, r *http.Request, limit int64) ([]byte, error) {
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	defer r.Body.Close()
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		writeError(w, http.StatusBadRequest, "bad_request", "读取请求体失败: "+err.Error())
		return nil, err
	}
	return raw, nil
}

func bundleString(raw json.RawMessage, key string) string {
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return ""
	}
	v, _ := doc[key].(string)
	return v
}

func mustMarshal(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}

func lenAny(v any) int {
	if a, ok := v.([]any); ok {
		return len(a)
	}
	return 0
}

func intFromAny(v any) int {
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	case json.Number:
		i, _ := n.Int64()
		return int(i)
	}
	return 0
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for n > 0 {
		b = append([]byte{'0' + byte(n%10)}, b...)
		n /= 10
	}
	return string(b)
}
