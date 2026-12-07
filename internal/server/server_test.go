package server_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"keyannot/internal/server"
	"keyannot/internal/stub"
	"keyannot/web"
)

func newTestServer(t *testing.T, mode stub.Mode) *httptest.Server {
	t.Helper()
	cfg := stub.DefaultConfig()
	cfg.LatencyMS = 0
	cfg.Mode = mode
	st := stub.NewStore(cfg)
	return httptest.NewServer(server.New(st, web.Assets).Handler())
}

func getJSON(t *testing.T, ts *httptest.Server, path string) map[string]any {
	t.Helper()
	resp, err := http.Get(ts.URL + path)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatalf("解码 %s 失败: %v", path, err)
	}
	return body
}

func TestHealthLabelsSamples(t *testing.T) {
	ts := newTestServer(t, stub.ModeOKAll)
	defer ts.Close()

	health := getJSON(t, ts, "/api/v1/health")
	if health["apiVersion"] != server.APIVersion || health["stub"] != true {
		t.Fatalf("health 契约错误: %+v", health)
	}
	labels := getJSON(t, ts, "/api/v1/labels")
	if arr, ok := labels["labels"].([]any); !ok || len(arr) != 6 {
		t.Fatalf("应有 6 个标签， got %+v", labels["labels"])
	}
	samples := getJSON(t, ts, "/api/v1/samples")
	if arr, ok := samples["samples"].([]any); !ok || len(arr) != 24 {
		t.Fatalf("应有 24 条样本， got %v", samples["samples"])
	}
}

func TestSubmitFailureResponseAndIdempotentReplay(t *testing.T) {
	ts := newTestServer(t, stub.ModeFailAll)
	defer ts.Close()

	payload := `{"opId":"http-op-1","sampleId":"kb-0001","labelId":"defect","revision":1}`
	resp, err := http.Post(ts.URL+"/api/v1/annotations/submit", "application/json", bytes.NewBufferString(payload))
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusBadGateway {
		t.Fatalf("全失败策略应返回 502， got %d", resp.StatusCode)
	}
	var body map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&body)
	resp.Body.Close()
	outcome, _ := body["outcome"].(map[string]any)
	if outcome["status"] != "failed" || outcome["code"] != stub.CodeStubFailAll {
		t.Fatalf("失败响应应携带 outcome， got %+v", body)
	}

	// 切换为全部成功后，同一 OpID 重放仍复用首次（失败）结果。
	cfgReq := `{"mode":"ok-all"}`
	cfgResp, err := http.Post(ts.URL+"/api/v1/stub/config", "application/json", bytes.NewBufferString(cfgReq))
	if err != nil {
		t.Fatal(err)
	}
	cfgResp.Body.Close()

	resp2, err := http.Post(ts.URL+"/api/v1/annotations/submit", "application/json", bytes.NewBufferString(payload))
	if err != nil {
		t.Fatal(err)
	}
	defer resp2.Body.Close()
	var replay map[string]any
	_ = json.NewDecoder(resp2.Body).Decode(&replay)
	replayOutcome, _ := replay["outcome"].(map[string]any)
	if replayOutcome["reused"] != true || replayOutcome["status"] != "failed" {
		t.Fatalf("同 OpID 重放应复用原失败结果， got %+v", replay)
	}
}

func TestSubmitSuccessAfterPolicySwitch(t *testing.T) {
	ts := newTestServer(t, stub.ModeMixed)
	defer ts.Close()

	// 先切到 ok-all，新 OpID 应成功。
	_, err := http.Post(ts.URL+"/api/v1/stub/config", "application/json",
		bytes.NewBufferString(`{"mode":"ok-all"}`))
	if err != nil {
		t.Fatal(err)
	}
	payload := `{"opId":"http-op-ok","sampleId":"kb-0002","labelId":"feature","revision":3}`
	resp, err := http.Post(ts.URL+"/api/v1/annotations/submit", "application/json", bytes.NewBufferString(payload))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("ok-all 应返回 200， got %d", resp.StatusCode)
	}
	var body map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&body)
	outcome, _ := body["outcome"].(map[string]any)
	if outcome["status"] != "success" || outcome["revision"].(float64) != 3 {
		t.Fatalf("成功结果错误：%+v", body)
	}
}

func TestBatchEndpointClassifiesAllItems(t *testing.T) {
	ts := newTestServer(t, stub.ModeFailAll)
	defer ts.Close()

	reqBody := map[string]any{
		"runId": "http-batch-run",
		"items": []map[string]any{
			{"opId": "b1", "sampleId": "kb-0001", "labelId": "defect"},
			{"opId": "b2", "sampleId": "kb-0002", "labelId": "feature"},
		},
	}
	raw, _ := json.Marshal(reqBody)
	resp, err := http.Post(ts.URL+"/api/v1/annotations/batch", "application/json", bytes.NewBuffer(raw))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("批量接口本身应 200（逐项结果在 body）， got %d", resp.StatusCode)
	}
	var body map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&body)
	batch, _ := body["batch"].(map[string]any)
	summary, _ := batch["summary"].(map[string]any)
	if summary["failed"].(float64) != 2 || summary["success"].(float64) != 0 {
		t.Fatalf("fail-all 批量汇总错误：%+v", summary)
	}
	results, _ := batch["results"].([]any)
	if len(results) != 2 {
		t.Fatalf("应返回逐项结果")
	}
}

func TestInvalidConfigRejected(t *testing.T) {
	ts := newTestServer(t, stub.ModeMixed)
	defer ts.Close()
	resp, err := http.Post(ts.URL+"/api/v1/stub/config", "application/json",
		bytes.NewBufferString(`{"mode":"nope"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("非法策略应 400， got %d", resp.StatusCode)
	}
}

func TestStaticFrontendServedWithFallback(t *testing.T) {
	ts := newTestServer(t, stub.ModeOKAll)
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("/ 应 200， got %d", resp.StatusCode)
	}
	buf := new(bytes.Buffer)
	buf.ReadFrom(resp.Body)
	if !strings.Contains(buf.String(), `data-testid="workbench"`) {
		t.Fatal("首页应包含工作台挂载点")
	}

	jsResp, err := http.Get(ts.URL + "/js/app.js")
	if err != nil {
		t.Fatal(err)
	}
	defer jsResp.Body.Close()
	if jsResp.StatusCode != http.StatusOK || !strings.Contains(jsResp.Header.Get("Content-Type"), "javascript") {
		t.Fatalf("app.js 应作为 JS 提供：status=%d ct=%s", jsResp.StatusCode, jsResp.Header.Get("Content-Type"))
	}

	fallback, err := http.Get(ts.URL + "/some/client/route")
	if err != nil {
		t.Fatal(err)
	}
	defer fallback.Body.Close()
	if fallback.StatusCode != http.StatusOK {
		t.Fatalf("未知路径应回退 index.html， got %d", fallback.StatusCode)
	}
}
