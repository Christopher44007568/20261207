package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"time"
)

// TimeoutRecord describes one timeout callback registered by a page instance.
type TimeoutRecord struct {
	ID         string `json:"id"`
	InstanceID string `json:"instanceId"`
	PageID     string `json:"pageId"`
	DelayMS    int    `json:"delayMs"`
	ArmedAt    int64  `json:"armedAt"`
}

// ReplayEvent is pushed to clients when the server replays a timeout once.
type ReplayEvent struct {
	Kind       string `json:"kind"` // always "timeout-replay"
	ID         string `json:"id"`
	InstanceID string `json:"instanceId"`
	PageID     string `json:"pageId"`
	ReplayedAt int64  `json:"replayedAt"`
}

// Hub tracks armed timeouts and fans replay events out to SSE subscribers.
// It is deliberately stateless about page selection: replaying a timeout
// must never change which page the client has selected.
type Hub struct {
	mu        sync.Mutex
	last      *TimeoutRecord
	replayed  map[string]bool
	subscribe chan chan ReplayEvent
}

func NewHub() *Hub {
	return &Hub{
		subscribe: make(chan chan ReplayEvent, 16),
		replayed:  make(map[string]bool),
	}
}

// Arm registers (or replaces) the most recent timeout descriptor.
func (h *Hub) Arm(rec TimeoutRecord) {
	h.mu.Lock()
	defer h.mu.Unlock()
	rec.ArmedAt = time.Now().UnixMilli()
	cp := rec
	h.last = &cp
}

// ReplayOnce replays the most recently armed timeout exactly once per ID.
// It returns the event broadcast to subscribers, or an error when there is
// nothing to replay. Replays never carry page-selection state.
func (h *Hub) ReplayOnce() (ReplayEvent, error) {
	h.mu.Lock()
	if h.last == nil {
		h.mu.Unlock()
		return ReplayEvent{}, errors.New("no timeout armed")
	}
	rec := *h.last
	if h.replayed[rec.ID] {
		h.mu.Unlock()
		return ReplayEvent{}, fmt.Errorf("timeout %q already replayed", rec.ID)
	}
	h.replayed[rec.ID] = true
	h.mu.Unlock()

	evt := ReplayEvent{
		Kind:       "timeout-replay",
		ID:         rec.ID,
		InstanceID: rec.InstanceID,
		PageID:     rec.PageID,
		ReplayedAt: time.Now().UnixMilli(),
	}
	// Non-blocking fan-out to current subscribers.
	for {
		select {
		case ch := <-h.subscribe:
			select {
			case ch <- evt:
			default:
			}
		default:
			return evt, nil
		}
	}
}

// Events returns a channel that receives replay events until the request ends.
func (h *Hub) Events() chan ReplayEvent {
	ch := make(chan ReplayEvent, 4)
	h.subscribe <- ch
	return ch
}

// Handler exposes the HTTP API for the lifecycle-cleaner demo.
type Handler struct {
	hub *Hub
	mux *http.ServeMux
}

func NewHandler(hub *Hub) *Handler {
	h := &Handler{hub: hub, mux: http.NewServeMux()}
	h.mux.HandleFunc("POST /api/timeouts", h.armTimeout)
	h.mux.HandleFunc("POST /api/replay-timeout", h.replayTimeout)
	h.mux.HandleFunc("GET /api/events", h.events)
	return h
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.mux.ServeHTTP(w, r)
}

func (h *Handler) armTimeout(w http.ResponseWriter, r *http.Request) {
	var rec TimeoutRecord
	if err := json.NewDecoder(r.Body).Decode(&rec); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}
	if rec.ID == "" || rec.InstanceID == "" {
		http.Error(w, "id and instanceId are required", http.StatusBadRequest)
		return
	}
	h.hub.Arm(rec)
	writeJSON(w, http.StatusAccepted, map[string]any{"armed": rec.ID})
}

func (h *Handler) replayTimeout(w http.ResponseWriter, r *http.Request) {
	evt, err := h.hub.ReplayOnce()
	if err != nil {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	writeJSON(w, http.StatusOK, evt)
}

func (h *Handler) events(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	ch := h.hub.Events()
	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case evt := <-ch:
			payload, _ := json.Marshal(evt)
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", evt.Kind, payload)
			flusher.Flush()
		}
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
