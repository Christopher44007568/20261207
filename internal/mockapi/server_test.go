package mockapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHealth(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	Handler().ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
}

func TestItemsScenarios(t *testing.T) {
	tests := []struct {
		name       string
		url        string
		wantStatus int
		wantOK     bool
		wantItems  int
	}{
		{"default success", "/api/items", http.StatusOK, true, 12},
		{"limited success", "/api/items?limit=3", http.StatusOK, true, 3},
		{"empty result", "/api/items?scenario=empty", http.StatusOK, true, 0},
		{"failure", "/api/items?scenario=error", http.StatusInternalServerError, false, 0},
		{"bad request", "/api/items?scenario=bad-request", http.StatusBadRequest, false, 0},
		{"unauthorized", "/api/items?scenario=unauthorized", http.StatusUnauthorized, false, 0},
		{"unknown scenario", "/api/items?scenario=nope", http.StatusBadRequest, false, 0},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tt.url, nil)
			rec := httptest.NewRecorder()
			Handler().ServeHTTP(rec, req)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d", rec.Code, tt.wantStatus)
			}

			var body apiResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatalf("decode response: %v", err)
			}
			if body.OK != tt.wantOK {
				t.Fatalf("ok = %v, want %v", body.OK, tt.wantOK)
			}
			if len(body.Items) != tt.wantItems {
				t.Fatalf("items = %d, want %d", len(body.Items), tt.wantItems)
			}
			if !tt.wantOK && body.Error == nil {
				t.Fatal("expected structured error payload")
			}
		})
	}
}

func TestFlakyAlternates(t *testing.T) {
	var statuses []int
	for attempt := 0; attempt < 4; attempt++ {
		req := httptest.NewRequest(http.MethodGet, "/api/items?scenario=flaky", nil)
		rec := httptest.NewRecorder()
		Handler().ServeHTTP(rec, req)
		statuses = append(statuses, rec.Code)
	}

	want := []int{http.StatusOK, http.StatusServiceUnavailable,
		http.StatusOK, http.StatusServiceUnavailable}
	for index, status := range statuses {
		if status != want[index] {
			t.Fatalf("attempt %d status = %d, want %d (sequence %v)",
				index, status, want[index], statuses)
		}
	}

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/items?scenario=flaky", nil)
	Handler().ServeHTTP(rec, req)

	rec2 := httptest.NewRecorder()
	req2 := httptest.NewRequest(http.MethodGet, "/api/items?scenario=flaky", nil)
	Handler().ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusServiceUnavailable ||
		rec2.Header().Get("Retry-After") == "" {
		t.Fatal("flaky failure should be 503 and carry Retry-After header")
	}
}

func TestScenarioFromHeader(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/items", nil)
	req.Header.Set("X-Mock-Scenario", "empty")
	rec := httptest.NewRecorder()
	Handler().ServeHTTP(rec, req)

	var body apiResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if !body.OK || len(body.Items) != 0 {
		t.Fatalf("header scenario not honored: %+v", body)
	}
}

func TestEmptyScenarioSerializesEmptyArray(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/items?scenario=empty", nil)
	rec := httptest.NewRecorder()
	Handler().ServeHTTP(rec, req)

	body := rec.Body.String()
	if !strings.Contains(body, `"items":[]`) {
		t.Fatalf("empty scenario must serialize an explicit empty array, got %s", body)
	}
}

func TestMethodNotAllowed(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/items", nil)
	rec := httptest.NewRecorder()
	Handler().ServeHTTP(rec, req)

	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want 405", rec.Code)
	}
}
