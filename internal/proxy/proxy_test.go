package proxy

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestProxyForwardsAndKeepsVersionStamp(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Forwarded-By") != Version {
			t.Errorf("missing forwarded-by header")
		}
		w.Header().Set("X-Upstream-Thing", "present")
		w.WriteHeader(http.StatusTeapot)
		_, _ = w.Write([]byte("upstream-body"))
	}))
	defer upstream.Close()

	srv := NewServer(Config{MockDir: "../../testdata", Upstream: upstream.URL})
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/proxy?url=%2Fmock%2Falpha.txt", nil)
	srv.Handler().ServeHTTP(rec, req)

	if rec.Code != http.StatusTeapot {
		t.Fatalf("status = %d, want 418", rec.Code)
	}
	if rec.Body.String() != "upstream-body" {
		t.Fatalf("body = %q", rec.Body.String())
	}
	if rec.Header().Get(HeaderProxyVersion) != Version {
		t.Fatal("代理版本头在转发响应上丢失")
	}
	if rec.Header().Get("X-Upstream-Thing") != "present" {
		t.Fatal("上游响应头未透传")
	}
}

func TestProxyRejectsMissingURL(t *testing.T) {
	srv := NewServer(Config{MockDir: "../../testdata"})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/proxy", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
}
