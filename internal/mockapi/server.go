package mockapi

import (
	"encoding/json"
	"math/rand"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

// Item is the payload returned by the mock layout API.
type Item struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	Selected bool   `json:"selected"`
}

type apiResponse struct {
	OK       bool      `json:"ok"`
	Scenario string    `json:"scenario,omitempty"`
	Items    []Item    `json:"items,omitempty"`
	Error    *apiError `json:"error,omitempty"`
}

// MarshalJSON keeps empty success results explicit ("items": []) rather than
// letting a nil slice disappear from the response.
func (r apiResponse) MarshalJSON() ([]byte, error) {
	items := r.Items
	if r.OK && items == nil {
		items = []Item{}
	}
	type envelope struct {
		OK       bool      `json:"ok"`
		Scenario string    `json:"scenario,omitempty"`
		Items    *[]Item   `json:"items,omitempty"`
		Error    *apiError `json:"error,omitempty"`
	}
	var itemsField *[]Item
	if r.OK {
		itemsField = &items
	}
	return json.Marshal(envelope{
		OK:       r.OK,
		Scenario: r.Scenario,
		Items:    itemsField,
		Error:    r.Error,
	})
}

type apiError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// Handler builds the HTTP mux used by both the server and the tests.
func Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", handleHealth)
	mux.HandleFunc("/api/items", handleItems)
	return mux
}

func handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func handleItems(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeAPIError(w, http.StatusMethodNotAllowed, "method_not_allowed",
			"only GET is supported")
		return
	}

	q := r.URL.Query()
	scenario := firstNonEmpty(q.Get("scenario"), r.Header.Get("X-Mock-Scenario"))
	limit, _ := strconv.Atoi(q.Get("limit"))

	switch scenario {
	case "", "success":
		writeJSON(w, http.StatusOK, apiResponse{OK: true, Scenario: "success",
			Items: sampleItems(limit)})
	case "empty":
		writeJSON(w, http.StatusOK, apiResponse{OK: true, Scenario: "empty", Items: []Item{}})
	case "error", "fail":
		writeAPIError(w, http.StatusInternalServerError, "upstream_failure",
			"mock upstream returned a failure response")
	case "bad-request":
		writeAPIError(w, http.StatusBadRequest, "bad_request",
			"mock API rejected the request parameters")
	case "unauthorized":
		writeAPIError(w, http.StatusUnauthorized, "unauthorized",
			"mock API requires authentication")
	case "flaky":
		// Every other flaky request fails so callers can exercise retry logic.
		if n := atomic.AddUint64(&flakyCounter, 1); n%2 == 0 {
			w.Header().Set("Retry-After", "1")
			writeAPIError(w, http.StatusServiceUnavailable, "transient_failure",
				"mock API is temporarily unavailable, retry later")
			return
		}
		writeJSON(w, http.StatusOK, apiResponse{OK: true, Scenario: "flaky",
			Items: sampleItems(limit)})
	case "slow":
		delay := 1500 * time.Millisecond
		if ms, err := strconv.Atoi(q.Get("delayMs")); err == nil && ms > 0 && ms <= 5000 {
			delay = time.Duration(ms) * time.Millisecond
		}
		select {
		case <-time.After(delay):
		case <-r.Context().Done():
			return
		}
		writeJSON(w, http.StatusOK, apiResponse{OK: true, Scenario: "slow",
			Items: sampleItems(limit)})
	default:
		writeAPIError(w, http.StatusBadRequest, "unknown_scenario",
			"unknown mock scenario: "+scenario)
	}
}

var flakyCounter uint64

func sampleItems(limit int) []Item {
	labels := []string{"Alpha", "Bravo", "Charlie", "Delta", "Echo",
		"Foxtrot", "Golf", "Hotel", "India", "Juliet", "Kilo", "Lima"}
	if limit <= 0 || limit > len(labels) {
		limit = len(labels)
	}
	items := make([]Item, 0, limit)
	rng := rand.New(rand.NewSource(int64(limit * 7)))
	pick := rng.Intn(limit)
	for index := 0; index < limit; index++ {
		items = append(items, Item{
			ID:       "item-" + strconv.Itoa(index+1),
			Label:    labels[index],
			Selected: index == pick,
		})
	}
	return items
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func writeAPIError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(apiResponse{
		OK:    false,
		Error: &apiError{Code: code, Message: message},
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
