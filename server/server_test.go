package server

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestManifestContainsSuccessAndFailureSources(t *testing.T) {
	stub := New()
	req := httptest.NewRequest(http.MethodGet, "/api/manifest?batch=alpha", nil)
	rec := httptest.NewRecorder()

	stub.Handler().ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("清单状态码 = %d, 期望 200", rec.Code)
	}
	var manifest Manifest
	if err := json.Unmarshal(rec.Body.Bytes(), &manifest); err != nil {
		t.Fatalf("清单不是合法 JSON: %v", err)
	}
	if manifest.BatchID != "alpha" || len(manifest.Sources) == 0 {
		t.Fatalf("清单内容异常: %+v", manifest)
	}

	var brokenCount int
	for _, source := range manifest.Sources {
		if strings.Contains(source.URL, "-broken.") {
			brokenCount++
		}
	}
	if brokenCount != 1 {
		t.Fatalf("期望恰好 1 个失败来源, 实际 %d", brokenCount)
	}

	// beta 批次必须是独立清单，验证批次切换后前端拿到的是新数据。
	reqBeta := httptest.NewRequest(http.MethodGet, "/api/manifest?batch=beta", nil)
	recBeta := httptest.NewRecorder()
	stub.Handler().ServeHTTP(recBeta, reqBeta)
	var beta Manifest
	_ = json.Unmarshal(recBeta.Body.Bytes(), &beta)
	if beta.BatchID != "alpha" && beta.BatchID != "beta" {
		t.Fatalf("未知批次标识: %s", beta.BatchID)
	}
	if beta.BatchID != "beta" {
		t.Fatalf("批次参数未生效, 得到 %s", beta.BatchID)
	}
}

func TestImageEndpointServesPNGAndBrokenSourceFails(t *testing.T) {
	stub := New()

	req := httptest.NewRequest(http.MethodGet, "/images/alpha-0.png", nil)
	rec := httptest.NewRecorder()
	stub.Handler().ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("正常图片状态码 = %d", rec.Code)
	}
	if contentType := rec.Header().Get("Content-Type"); contentType != "image/png" {
		t.Fatalf("Content-Type = %q, 期望 image/png", contentType)
	}
	body, _ := io.ReadAll(rec.Body)
	if !strings.HasPrefix(string(body), "\x89PNG") {
		t.Fatal("返回内容不是 PNG 字节")
	}

	reqBroken := httptest.NewRequest(http.MethodGet, "/images/alpha-broken.png", nil)
	recBroken := httptest.NewRecorder()
	stub.Handler().ServeHTTP(recBroken, reqBroken)
	if recBroken.Code != http.StatusInternalServerError {
		t.Fatalf("损坏来源状态码 = %d, 期望 500", recBroken.Code)
	}

	reqMissing := httptest.NewRequest(http.MethodGet, "/images/nonexistent.png", nil)
	recMissing := httptest.NewRecorder()
	stub.Handler().ServeHTTP(recMissing, reqMissing)
	if recMissing.Code != http.StatusNotFound {
		t.Fatalf("未知图片状态码 = %d, 期望 404", recMissing.Code)
	}
}

func TestBlockingClientRejectsExternalHost(t *testing.T) {
	stub := New()
	// 公共示例地址必须在拨号阶段被拦截；即使网络可用也不会真正发出请求。
	_, err := stub.BlockedClient().Get("http://example.com/image.png")
	if !errors.Is(err, ErrExternalNetworkBlocked) {
		t.Fatalf("外网请求未被阻断, err = %v", err)
	}
}

func TestBlockingClientAllowsLoopback(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("local-ok"))
	}))
	defer upstream.Close()

	stub := New()
	response, err := stub.BlockedClient().Get(upstream.URL)
	if err != nil {
		t.Fatalf("回环请求不应被阻断: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("回环请求状态码 = %d", response.StatusCode)
	}
}

func TestAssertLocalURL(t *testing.T) {
	if err := assertLocalURL("/images/alpha-0.png"); err != nil {
		t.Fatalf("相对路径应放行: %v", err)
	}
	if err := assertLocalURL("http://127.0.0.1:8080/x.png"); err != nil {
		t.Fatalf("回环地址应放行: %v", err)
	}
	if err := assertLocalURL("https://example.com/x.png"); !errors.Is(err, ErrExternalNetworkBlocked) {
		t.Fatalf("外网地址应被阻断, err = %v", err)
	}
}
