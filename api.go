package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
)

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func clientID(r *http.Request) string {
	id := r.Header.Get("X-Client-Id")
	if id == "" {
		id = "anonymous"
	}
	return id
}

// handleErr 统一错误响应；并发冲突返回 409。
func handleErr(w http.ResponseWriter, err error) {
	if errors.Is(err, ErrStaleBase) {
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
}

func registerAPI(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/state", handleState)
	mux.HandleFunc("POST /api/annotations", handleCreate)
	mux.HandleFunc("POST /api/annotations/", handleAnnotationAction) // {id}/copy | {id}/confirm
	mux.HandleFunc("POST /api/versions", handleApplyVersion)
	mux.HandleFunc("POST /api/versions/restore", handleRestoreVersion)
	mux.HandleFunc("GET /api/scenario", handleGetScenario)
	mux.HandleFunc("POST /api/scenario", handleSwitchScenario)
}

func handleState(w http.ResponseWriter, r *http.Request) {
	store.mu.Lock()
	defer store.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{
		"scenario":    CurrentScenario(),
		"version":     store.currentVersion(),
		"versions":    store.versions,
		"annotations": store.sortedAnnotations(),
		"opLog":       store.opLog,
	})
}

type createReq struct {
	Anchor      Anchor   `json:"anchor"`
	Comment     string   `json:"comment"`
	Text        string   `json:"text"`
	Fragments   []string `json:"fragments"`
	BaseVersion int      `json:"baseVersion"`
}

func handleCreate(w http.ResponseWriter, r *http.Request) {
	var req createReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		handleErr(w, err)
		return
	}
	anno, err := store.CreateAnnotation(clientID(r), req.Anchor, req.Comment, req.Text, req.Fragments, req.BaseVersion)
	if err != nil {
		handleErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, anno)
}

type actionReq struct {
	Accept      *bool `json:"accept"`
	BaseVersion int   `json:"baseVersion"`
}

func handleAnnotationAction(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/api/annotations/")
	parts := strings.SplitN(rest, "/", 2)
	if len(parts) != 2 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "unknown action"})
		return
	}
	id, action := parts[0], parts[1]
	var req actionReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		handleErr(w, err)
		return
	}
	switch action {
	case "copy":
		anno, err := store.CopyAnnotation(clientID(r), id, req.BaseVersion)
		if err != nil {
			handleErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, anno)
	case "confirm":
		accept := req.Accept != nil && *req.Accept
		anno, err := store.ConfirmAnnotation(clientID(r), id, accept, req.BaseVersion)
		if err != nil {
			handleErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, anno)
	default:
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "unknown action"})
	}
}

type versionReq struct {
	Paragraphs  []string `json:"paragraphs"`
	BaseVersion int      `json:"baseVersion"`
}

func handleApplyVersion(w http.ResponseWriter, r *http.Request) {
	var req versionReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		handleErr(w, err)
		return
	}
	v, err := store.ApplyVersion(clientID(r), req.Paragraphs, req.BaseVersion)
	if err != nil {
		handleErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, v)
}

type restoreReq struct {
	VersionID   int `json:"versionId"`
	BaseVersion int `json:"baseVersion"`
}

func handleRestoreVersion(w http.ResponseWriter, r *http.Request) {
	var req restoreReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		handleErr(w, err)
		return
	}
	v, err := store.RestoreVersion(clientID(r), req.VersionID, req.BaseVersion)
	if err != nil {
		handleErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, v)
}

func handleGetScenario(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"current":   CurrentScenario(),
		"available": []string{"default", "conflict", "split-merge", "delete-restore"},
	})
}

func handleSwitchScenario(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		handleErr(w, err)
		return
	}
	if !SwitchScenario(req.Name) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unknown scenario"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"current": CurrentScenario()})
}
