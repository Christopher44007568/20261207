package mockapi

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sync"
	"time"
)

type activeJob struct {
	cancel chan struct{}
	once   sync.Once
}

func (job *activeJob) stop() {
	job.once.Do(func() {
		close(job.cancel)
	})
}

type Handler struct {
	mu             sync.Mutex
	activeScenario string
	sessions       map[string]Session
	results        map[string]Result
	jobs           map[string]*activeJob
	startedAt      time.Time
}

func NewHandler() *Handler {
	h := &Handler{
		activeScenario: "steady",
		sessions:       make(map[string]Session),
		results:        make(map[string]Result),
		jobs:           make(map[string]*activeJob),
		startedAt:      time.Now().UTC(),
	}
	return h
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/api/health":
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "time": time.Now().UTC()})
	case r.Method == http.MethodGet && r.URL.Path == "/api/scenarios":
		h.listScenarios(w)
	case r.Method == http.MethodPost && r.URL.Path == "/api/scenarios/select":
		h.selectScenario(w, r)
	case r.Method == http.MethodPost && r.URL.Path == "/api/sessions":
		h.createSession(w, r)
	case r.Method == http.MethodPost && r.URL.Path == "/api/interactions":
		h.sampleInteraction(w, r)
	case r.Method == http.MethodPost && r.URL.Path == "/api/interactions/cancel":
		h.cancelInteraction(w, r)
	default:
		writeError(w, http.StatusNotFound, "not_found", "接口不存在")
	}
}

func (h *Handler) listScenarios(w http.ResponseWriter) {
	h.mu.Lock()
	active := h.activeScenario
	h.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{
		"active":    active,
		"scenarios": scenarios,
	})
}

func (h *Handler) selectScenario(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ScenarioID string `json:"scenarioId"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}
	var selected *Scenario
	for index := range scenarios {
		if scenarios[index].ID == body.ScenarioID {
			selected = &scenarios[index]
			break
		}
	}
	if selected == nil {
		writeError(w, http.StatusBadRequest, "unknown_scenario", "场景不存在")
		return
	}
	h.mu.Lock()
	h.activeScenario = selected.ID
	h.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{
		"active":   selected.ID,
		"scenario": selected,
	})
}

func (h *Handler) createSession(w http.ResponseWriter, r *http.Request) {
	var body struct {
		PageID string `json:"pageId"`
		Reason string `json:"reason"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}
	if body.PageID == "" {
		writeError(w, http.StatusBadRequest, "missing_page", "pageId 不能为空")
		return
	}
	h.mu.Lock()
	session := Session{
		ID:         randomID("sess"),
		PageID:     body.PageID,
		ScenarioID: h.activeScenario,
		CreatedAt:  time.Now().UTC(),
		Reason:     body.Reason,
	}
	h.sessions[session.ID] = session
	h.mu.Unlock()
	writeJSON(w, http.StatusCreated, session)
}

func (h *Handler) lookupSession(id string) (Session, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	session, ok := h.sessions[id]
	return session, ok
}

func (h *Handler) scenario(id string) Scenario {
	for index := range scenarios {
		if scenarios[index].ID == id {
			return scenarios[index]
		}
	}
	return scenarios[0]
}

func (h *Handler) cancelInteraction(w http.ResponseWriter, r *http.Request) {
	var body struct {
		SessionID     string `json:"sessionId"`
		InteractionID string `json:"interactionId"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}
	key := jobKey(body.SessionID, body.InteractionID)
	h.mu.Lock()
	job, ok := h.jobs[key]
	h.mu.Unlock()
	if ok {
		job.stop()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"canceled": true,
		"released": []string{"mock-request", "raf-loop", "layout-observer"},
	})
}

func (h *Handler) releaseJob(key string) {
	h.mu.Lock()
	delete(h.jobs, key)
	h.mu.Unlock()
}

func (h *Handler) releaseAll() {
	h.mu.Lock()
	defer h.mu.Unlock()
	for key, job := range h.jobs {
		job.stop()
		delete(h.jobs, key)
	}
}

func randomID(prefix string) string {
	raw := make([]byte, 8)
	if _, err := rand.Read(raw); err != nil {
		return prefix + "-" + time.Now().UTC().Format("150405.000")
	}
	return prefix + "-" + hex.EncodeToString(raw)
}

func jobKey(sessionID, interactionID string) string {
	return sessionID + "/" + interactionID
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"error": code, "message": message})
}

func decodeJSON(r *http.Request, target any) error {
	decoder := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return errors.New("请求体不是有效 JSON")
	}
	return nil
}
