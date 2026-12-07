package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestPanoHandlerOK(t *testing.T) {
	rec := httptest.NewRecorder()
	panoHandler(rec, httptest.NewRequest(http.MethodGet, "/api/panorama", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("want 200, got %d", rec.Code)
	}
	var cfg panoConfig
	if err := json.Unmarshal(rec.Body.Bytes(), &cfg); err != nil {
		t.Fatalf("invalid JSON: %v", err)
	}
	if cfg.Status != "ok" || cfg.Image == "" {
		t.Fatalf("unexpected config: %+v", cfg)
	}
}

func TestPanoHandlerFailures(t *testing.T) {
	cases := []struct {
		fail     string
		wantCode int
		wantErr  string
	}{
		{"http", http.StatusServiceUnavailable, "UPSTREAM_DOWN"},
		{"biz", http.StatusOK, "PANO_NOT_READY"},
	}
	for _, tc := range cases {
		rec := httptest.NewRecorder()
		panoHandler(rec, httptest.NewRequest(http.MethodGet, "/api/panorama?fail="+tc.fail, nil))
		if rec.Code != tc.wantCode {
			t.Errorf("fail=%s: want %d, got %d", tc.fail, tc.wantCode, rec.Code)
		}
		var e apiError
		if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
			t.Errorf("fail=%s: invalid JSON: %v", tc.fail, err)
		}
		if e.Status != "error" || e.Code != tc.wantErr {
			t.Errorf("fail=%s: unexpected body %+v", tc.fail, e)
		}
	}

	rec := httptest.NewRecorder()
	panoHandler(rec, httptest.NewRequest(http.MethodGet, "/api/panorama?fail=garbage", nil))
	var v any
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err == nil {
		t.Error("fail=garbage: expected non-JSON body")
	}
}
