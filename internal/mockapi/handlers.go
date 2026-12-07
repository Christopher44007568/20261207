package mockapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	// DefaultLatencyMs simulates a slow mobile network so late-result races
	// can be reproduced locally.
	DefaultLatencyMs = 600
	maxLatencyMs     = 5000
)

// Handler wires the store to net/http routes.
type Handler struct {
	Store *Store
}

func NewHandler(store *Store) *Handler {
	return &Handler{Store: store}
}

// Routes returns a ready-to-mount ServeMux with the sample API plus a health
// check used by local integration tests.
func (h *Handler) Routes() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/feed", h.handleFeed)
	mux.HandleFunc("POST /api/items/{id}/mark", h.handleMark)
	mux.HandleFunc("POST /api/items/{id}/reorder", h.handleReorder)
	mux.HandleFunc("GET /api/health", h.handleHealth)
	return mux
}

func (h *Handler) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "items": h.Store.SnapshotLen()})
}

func (h *Handler) handleFeed(w http.ResponseWriter, r *http.Request) {
	latency := queryLatency(r)
	owner := defaultOwner(r.URL.Query().Get("owner"))

	if err := queryFailure(r); err != nil {
		time.Sleep(latency)
		writeFeedError(w, http.StatusServiceUnavailable, owner, latency, err)
		return
	}
	time.Sleep(latency)

	items := h.Store.List()
	writeJSON(w, http.StatusOK, FeedResponse{
		OK:       true,
		Owner:    owner,
		Source:   "go-sample-api",
		Duration: int(latency / time.Millisecond),
		Items:    items,
	})
}

func (h *Handler) handleMark(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	latency := queryLatency(r)
	owner := defaultOwner(ownerFromBody(r, r.URL.Query().Get("owner")))

	if err := queryFailure(r); err != nil {
		time.Sleep(latency)
		writeActionError(w, http.StatusServiceUnavailable, "longpress", owner, err)
		return
	}
	time.Sleep(latency)

	item, ok := h.Store.Mark(id, owner)
	if !ok {
		writeActionError(w, http.StatusNotFound, "longpress", owner, errors.New("item not found: "+id))
		return
	}
	writeJSON(w, http.StatusOK, ActionResponse{
		OK:        true,
		Action:    "longpress",
		Owner:     owner,
		AppliedAt: time.Now().UTC().Format(time.RFC3339),
		Item:      &item,
	})
}

func (h *Handler) handleReorder(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	latency := queryLatency(r)
	owner := defaultOwner(ownerFromBody(r, r.URL.Query().Get("owner")))

	toOrder, err := strconv.Atoi(firstNonEmpty(r.URL.Query().Get("toOrder"), formValue(r, "toOrder")))
	if err != nil {
		writeActionError(w, http.StatusBadRequest, "drag", owner, errors.New("missing or invalid toOrder"))
		return
	}
	if err := queryFailure(r); err != nil {
		time.Sleep(latency)
		writeActionError(w, http.StatusServiceUnavailable, "drag", owner, err)
		return
	}
	time.Sleep(latency)

	item, from, to, ok := h.Store.Reorder(id, toOrder)
	if !ok {
		writeActionError(w, http.StatusNotFound, "drag", owner, errors.New("item not found: "+id))
		return
	}
	writeJSON(w, http.StatusOK, ActionResponse{
		OK:        true,
		Action:    "drag",
		Owner:     owner,
		AppliedAt: time.Now().UTC().Format(time.RFC3339),
		Item:      &item,
		FromOrder: from,
		ToOrder:   to,
	})
}

func queryLatency(r *http.Request) time.Duration {
	raw := r.URL.Query().Get("latencyMs")
	if raw == "" {
		raw = strconv.Itoa(DefaultLatencyMs)
	}
	ms, err := strconv.Atoi(raw)
	if err != nil || ms < 0 {
		ms = DefaultLatencyMs
	}
	if ms > maxLatencyMs {
		ms = maxLatencyMs
	}
	return time.Duration(ms) * time.Millisecond
}

func queryFailure(r *http.Request) error {
	code := strings.ToLower(r.URL.Query().Get("fail"))
	switch code {
	case "", "0", "false", "none":
		return nil
	case "timeout":
		return errors.New("simulated timeout: upstream did not respond")
	case "500":
		return errors.New("simulated server error")
	default:
		return errors.New("simulated failure: " + code)
	}
}

func ownerFromBody(r *http.Request, fallback string) string {
	var body struct {
		Owner string `json:"owner"`
	}
	dec := json.NewDecoder(r.Body)
	_ = dec.Decode(&body)
	return firstNonEmpty(body.Owner, fallback)
}

func formValue(r *http.Request, key string) string {
	if err := r.ParseForm(); err != nil {
		return ""
	}
	return r.FormValue(key)
}

func defaultOwner(owner string) string {
	if strings.TrimSpace(owner) == "" {
		return "child"
	}
	return owner
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func writeFeedError(w http.ResponseWriter, status int, owner string, latency time.Duration, err error) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(FeedResponse{
		OK:       false,
		Owner:    owner,
		Source:   "go-sample-api",
		Duration: int(latency / time.Millisecond),
		Items:    []FeedItem{},
		Error:    &ErrorBody{Code: strconv.Itoa(status), Message: err.Error()},
	})
}

func writeActionError(w http.ResponseWriter, status int, action, owner string, err error) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(ActionResponse{
		OK:     false,
		Action: action,
		Owner:  owner,
		Error:  &ErrorBody{Code: strconv.Itoa(status), Message: err.Error()},
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
