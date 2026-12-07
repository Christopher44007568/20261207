package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"layoutregression/internal/layoutdiff"
	"layoutregression/internal/scenarios"
)

func repoRoot(t *testing.T) string {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 6; i++ {
		if _, err := os.Stat(filepath.Join(dir, "web", "index.html")); err == nil {
			return dir
		}
		dir = filepath.Dir(dir)
	}
	t.Fatal("未找到仓库根（web/index.html）")
	return ""
}

func newTestServer(t *testing.T) (*Server, *httptest.Server) {
	t.Helper()
	root := repoRoot(t)
	srv, err := New(Config{
		Addr:    "127.0.0.1:0",
		WebDir:  filepath.Join(root, "web"),
		SrcDir:  filepath.Join(root, "src"),
		DataDir: filepath.Join(t.TempDir(), "evidence"),
	})
	if err != nil {
		t.Fatalf("New server: %v", err)
	}
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return srv, ts
}

func doJSON(t *testing.T, method, url string, body any) (int, map[string]any) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		reader = bytes.NewReader(raw)
	}
	req, _ := http.NewRequest(method, url, reader)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("请求 %s 失败: %v", url, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return resp.StatusCode, out
}

func TestHealthAndScenarios(t *testing.T) {
	_, ts := newTestServer(t)
	status, health := doJSON(t, http.MethodGet, ts.URL+"/api/health", nil)
	if status != 200 || health["ok"] != true {
		t.Fatalf("health 异常: %d %v", status, health)
	}
	status, data := doJSON(t, http.MethodGet, ts.URL+"/api/scenarios", nil)
	if status != 200 {
		t.Fatalf("scenarios status=%d", status)
	}
	list, ok := data["scenarios"].([]any)
	if !ok || len(list) != 3 {
		t.Fatalf("应有 3 个场景，得到 %v", data["scenarios"])
	}
	ids := map[string]bool{}
	for _, item := range list {
		sc := item.(map[string]any)
		ids[sc["id"].(string)] = true
		manifest := sc["manifest"].(map[string]any)
		if len(manifest) == 0 {
			t.Fatalf("场景 %s 缺少素材版本清单", sc["id"])
		}
	}
	for _, want := range []string{"font-replacement", "image-insertion", "async-block"} {
		if !ids[want] {
			t.Errorf("缺少场景 %s", want)
		}
	}

	// 字体与图片哈希必须由真实文件计算，证明版本锁定。
	_, font := doJSON(t, http.MethodGet, ts.URL+"/api/scenarios/font-replacement", nil)
	sc := font
	manifest := sc["manifest"].(map[string]any)
	base := manifest["font:lr-base"].(map[string]any)
	if len(base["sha256"].(string)) != 64 {
		t.Fatalf("字体 sha256 未计算: %v", base)
	}
	_, img := doJSON(t, http.MethodGet, ts.URL+"/api/scenarios/image-insertion", nil)
	imgManifest := img["manifest"].(map[string]any)
	hero := imgManifest["image:hero"].(map[string]any)
	if len(hero["sha256"].(string)) != 64 {
		t.Fatalf("图片 sha256 未计算: %v", hero)
	}
	if status, _ := doJSON(t, http.MethodGet, ts.URL+"/api/scenarios/nope", nil); status != 404 {
		t.Fatalf("未知场景应 404，得到 %d", status)
	}
}

func TestAsyncBlockEndpoint(t *testing.T) {
	_, ts := newTestServer(t)
	resp, err := http.Get(ts.URL + "/api/scenarios/async-block/block?delay=5")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 {
		t.Fatalf("异步片段状态异常: %d %s", resp.StatusCode, raw[:min(200, len(raw))])
	}
	var block struct {
		HTML string `json:"html"`
	}
	if err := json.Unmarshal(raw, &block); err != nil {
		t.Fatalf("异步片段 JSON 解析失败: %v", err)
	}
	if !strings.Contains(block.HTML, `data-lr-id="async-panel"`) {
		t.Fatalf("异步片段缺少 async-panel: %s", block.HTML[:min(200, len(block.HTML))])
	}
}

func loadVectorItem(t *testing.T, name, scenarioID string) DispatchItem {
	t.Helper()
	root := repoRoot(t)
	raw, err := os.ReadFile(filepath.Join(root, "testdata", "diff-cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var vf struct {
		Cases []struct {
			Name   string              `json:"name"`
			Policy layoutdiff.Policy   `json:"policy"`
			Before layoutdiff.Snapshot `json:"before"`
			After  layoutdiff.Snapshot `json:"after"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &vf); err != nil {
		t.Fatal(err)
	}
	for _, c := range vf.Cases {
		if c.Name == name {
			return DispatchItem{ScenarioID: scenarioID, Policy: c.Policy, Before: c.Before, After: c.After}
		}
	}
	t.Fatalf("向量 %s 不存在", name)
	return DispatchItem{}
}

func TestDispatchStreamConcurrentResults(t *testing.T) {
	srv, ts := newTestServer(t)
	items := []DispatchItem{
		loadVectorItem(t, "font-swap-real-move", "font-replacement"),
		loadVectorItem(t, "image-insertion-causal-shift", "image-insertion"),
		loadVectorItem(t, "async-block-appear", "async-block"),
	}
	reqBody := DispatchRequest{RunID: "go-stream-test", Items: items}
	raw, _ := json.Marshal(reqBody)
	resp, err := http.Post(ts.URL+"/api/regression/dispatch", "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		body, _ := io.ReadAll(resp.Body)
		t.Fatalf("stream status=%d body=%s", resp.StatusCode, body)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.Contains(ct, "application/x-ndjson") {
		t.Fatalf("Content-Type = %q", ct)
	}
	body, _ := io.ReadAll(resp.Body)
	lines := strings.Split(strings.TrimSpace(string(body)), "\n")
	var types []string
	resultByScenario := map[string]*layoutdiff.Result{}
	for _, line := range lines {
		var ev ItemEvent
		if err := json.Unmarshal([]byte(line), &ev); err != nil {
			t.Fatalf("NDJSON 行解析失败: %v line=%s", err, line)
		}
		types = append(types, ev.Type)
		if ev.Type == "scenario-result" {
			resultByScenario[ev.ScenarioID] = ev.Result
		}
	}
	if !contains(types, "run-start") || !contains(types, "run-complete") {
		t.Fatalf("缺少生命周期事件: %v", types)
	}
	if len(resultByScenario) != 3 {
		t.Fatalf("应分别下发 3 个场景结果，得到 %d", len(resultByScenario))
	}
	if resultByScenario["font-replacement"].Summary.Moved != 4 {
		t.Fatalf("字体场景 moved=%d", resultByScenario["font-replacement"].Summary.Moved)
	}
	if resultByScenario["image-insertion"].Summary.Hidden != 1 {
		t.Fatalf("图像场景 hidden=%d", resultByScenario["image-insertion"].Summary.Hidden)
	}
	// 证据已落盘并可通过 API 读回。
	status, list := doJSON(t, http.MethodGet, ts.URL+"/api/evidence", nil)
	if status != 200 {
		t.Fatalf("evidence list status=%d", status)
	}
	metas := list["evidence"].([]any)
	if len(metas) < 3 {
		t.Fatalf("证据索引应至少 3 条，得到 %d", len(metas))
	}
	status, bundle := doJSON(t, http.MethodGet, ts.URL+"/api/evidence/go-stream-test", nil)
	if status != 200 || bundle["runId"] != "go-stream-test" {
		t.Fatalf("证据包读回异常 status=%d", status)
	}
	_ = srv
}

func TestDispatchFaultAndItemError(t *testing.T) {
	_, ts := newTestServer(t)
	item := loadVectorItem(t, "hidden-transition-excluded", "font-replacement")

	// 整体故障注入 → 500 结构化错误。
	status, body := doJSON(t, http.MethodPost, ts.URL+"/api/regression/dispatch",
		DispatchRequest{RunID: "fault-run", InjectFault: true, Items: []DispatchItem{item}})
	if status != 500 {
		t.Fatalf("故障注入应 500，得到 %d", status)
	}
	errInfo, _ := body["error"].(map[string]any)
	if errInfo["code"] != "INJECTED_RUN_FAILURE" {
		t.Fatalf("错误码异常: %v", body)
	}

	// 单场景错误以 NDJSON 事件分别下发，其他场景不受影响。
	bad := item
	bad.InjectError = true
	good := loadVectorItem(t, "threshold-and-acceptance", "font-replacement")
	raw, _ := json.Marshal(DispatchRequest{RunID: "partial-run", Items: []DispatchItem{bad, good}})
	resp, err := http.Post(ts.URL+"/api/regression/run", "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var out struct {
		Events []ItemEvent `json:"events"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	var sawError, sawResult bool
	for _, ev := range out.Events {
		if ev.Type == "scenario-error" && ev.Error.Code == "INJECTED_SCENARIO_FAILURE" {
			sawError = true
		}
		if ev.Type == "scenario-result" && ev.Result != nil {
			sawResult = true
		}
	}
	if !sawError || !sawResult {
		t.Fatalf("部分失败应同时包含 error 与 result: %+v", out.Events)
	}
}

func TestCleanScenarioKeepsEvidence(t *testing.T) {
	_, ts := newTestServer(t)
	item := loadVectorItem(t, "font-swap-real-move", "font-replacement")
	_, _ = doJSON(t, http.MethodPost, ts.URL+"/api/regression/run",
		DispatchRequest{RunID: "clean-evidence-run", Items: []DispatchItem{item}})

	status, body := doJSON(t, http.MethodPost, ts.URL+"/api/scenarios/font-replacement/clean", nil)
	if status != 200 || body["cleaned"] != true {
		t.Fatalf("清理响应异常: %d %v", status, body)
	}
	if preserved, _ := body["preservedEvidence"].(float64); preserved < 1 {
		t.Fatalf("清理后应保留证据，得到 %v", body["preservedEvidence"])
	}
	if status, _ := doJSON(t, http.MethodGet, ts.URL+"/api/evidence/clean-evidence-run", nil); status != 200 {
		t.Fatalf("清理场景不得删除历史证据: status=%d", status)
	}
	if status, _ := doJSON(t, http.MethodPost, ts.URL+"/api/scenarios/unknown/clean", nil); status != 404 {
		t.Fatalf("未知场景清理应 404，得到 %d", status)
	}
}

func TestStaticAssetsAndSrcServed(t *testing.T) {
	_, ts := newTestServer(t)
	for _, path := range []string{"/", "/styles.css", "/src/app.js", "/src/layout-diff.js", "/assets/fonts/DejaVuSans.ttf", "/assets/img/hero-insert-v1.png"} {
		resp, err := http.Get(ts.URL + path)
		if err != nil {
			t.Fatalf("GET %s: %v", path, err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != 200 || len(body) == 0 {
			t.Errorf("静态资源 %s status=%d bytes=%d", path, resp.StatusCode, len(body))
		}
		if path == "/" && !strings.Contains(string(body), "布局稳定性回归器") {
			t.Error("首页缺少产品标题")
		}
	}
}

func TestDispatcherRunsItemsConcurrently(t *testing.T) {
	root := repoRoot(t)
	catalog := NewCatalog(filepath.Join(root, "web"))
	d := NewDispatcher(catalog)

	release := make(chan struct{})
	var mu sync.Mutex
	startTimes := make([]time.Time, 0, 3)
	d.CompareFn = func(runID string, item DispatchItem, _ *scenarios.Scenario) *layoutdiff.Result {
		mu.Lock()
		startTimes = append(startTimes, time.Now())
		mu.Unlock()
		<-release // 三个 goroutine 都启动后才放行；串行实现会死锁
		return &layoutdiff.Result{ScenarioID: item.ScenarioID, Verdict: "pass"}
	}

	req := &DispatchRequest{RunID: "concurrency", Items: []DispatchItem{
		{ScenarioID: "font-replacement"},
		{ScenarioID: "image-insertion"},
		{ScenarioID: "async-block"},
	}}
	done := make(chan struct{})
	var events []ItemEvent
	go func() {
		events = d.DispatchConcurrent(context.Background(), req, nil)
		close(done)
	}()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		mu.Lock()
		n := len(startTimes)
		mu.Unlock()
		if n == 3 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	mu.Lock()
	n := len(startTimes)
	var span time.Duration
	if n == 3 {
		span = startTimes[2].Sub(startTimes[0])
	}
	mu.Unlock()
	if n != 3 {
		close(release)
		t.Fatalf("三个比较任务未全部并发启动（启动数=%d）", n)
	}
	if span > 500*time.Millisecond {
		t.Fatalf("三个比较任务启动间隔过大，疑似非并发: %v", span)
	}
	close(release)
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("并发分发超时（可能退化为串行）")
	}
	if len(events) != 3 {
		t.Fatalf("应收到 3 个事件，得到 %d", len(events))
	}
}

func contains(list []string, want string) bool {
	for _, v := range list {
		if v == want {
			return true
		}
	}
	return false
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}
