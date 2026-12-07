package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func newTestServer(t *testing.T) (*Store, http.Handler) {
	t.Helper()
	store := NewStore()
	mux := http.NewServeMux()
	mux.HandleFunc("/proxy/execute", func(w http.ResponseWriter, r *http.Request) {
		handleExecute(store, w, r)
	})
	return store, mux
}

func postExecute(t *testing.T, h http.Handler, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/proxy/execute", bytes.NewBufferString(body))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestExecuteRecordsInOrderAndReplaysSameResult(t *testing.T) {
	store, h := newTestServer(t)

	first := postExecute(t, h, `{"task":"report","input":{"q":1},"idempotencyKey":"k1"}`)
	if first.Code != http.StatusOK {
		t.Fatalf("首次执行应成功，得到 %d", first.Code)
	}
	second := postExecute(t, h, `{"task":"report","input":{"q":2},"idempotencyKey":"k2"}`)
	if second.Code != http.StatusOK {
		t.Fatalf("第二次执行应成功，得到 %d", second.Code)
	}

	records := store.Records()
	if len(records) != 2 || records[0].Seq != 1 || records[1].Seq != 2 {
		t.Fatalf("记录应按调用先后排序: %+v", records)
	}
	if records[0].Mode != "execute" || records[1].Mode != "execute" {
		t.Fatalf("前两次应为真实执行: %+v", records)
	}

	// 回放同一输入，必须返回与首次完全相同的响应体。
	replay := postExecute(t, h, `{"task":"report","input":{"q":1},"replay":true}`)
	if replay.Code != http.StatusOK {
		t.Fatalf("回放应成功，得到 %d", replay.Code)
	}
	if replay.Body.String() != first.Body.String() {
		t.Fatalf("回放结果必须与首次一致\nfirst=%s\nreplay=%s", first.Body.String(), replay.Body.String())
	}
	records = store.Records()
	if records[2].Mode != "replay" {
		t.Fatalf("第三条记录应标记为 replay: %+v", records[2])
	}
}

func TestRetryWithSameIdempotencyKeyHasNoDuplicateSideEffect(t *testing.T) {
	store, h := newTestServer(t)

	first := postExecute(t, h, `{"task":"charge","input":{"id":"x"},"idempotencyKey":"idem-1"}`)
	if first.Code != http.StatusOK {
		t.Fatalf("首次执行失败: %d", first.Code)
	}
	retry := postExecute(t, h, `{"task":"charge","input":{"id":"x"},"idempotencyKey":"idem-1"}`)
	if retry.Code != http.StatusOK {
		t.Fatalf("重试应回放成功: %d", retry.Code)
	}
	if retry.Header().Get("X-Idempotent-Replay") != "1" {
		t.Fatalf("重试必须带幂等回放标记")
	}
	if retry.Body.String() != first.Body.String() {
		t.Fatalf("重试结果必须与首次一致")
	}

	records, _, idemCount := store.Snapshot()
	execModes, blockedModes := 0, 0
	for _, rec := range records {
		switch rec.Mode {
		case "execute":
			execModes++
		case "duplicate-blocked":
			blockedModes++
		}
	}
	if execModes != 1 || blockedModes != 1 {
		t.Fatalf("副作用只应执行一次，execute=%d blocked=%d", execModes, blockedModes)
	}
	if idemCount != 1 {
		t.Fatalf("幂等表应只有一个键，得到 %d", idemCount)
	}
}

func TestArmedFailureThenRecovery(t *testing.T) {
	store, h := newTestServer(t)
	store.ArmFailure("flaky", 1)

	failed := postExecute(t, h, `{"task":"flaky","input":{},"idempotencyKey":"f1"}`)
	if failed.Code != http.StatusInternalServerError {
		t.Fatalf("编排的失败应返回 500，得到 %d", failed.Code)
	}
	// 失败不写入幂等表，因此重算可以真正再次执行。
	recovered := postExecute(t, h, `{"task":"flaky","input":{},"idempotencyKey":"f1"}`)
	if recovered.Code != http.StatusOK {
		t.Fatalf("重算应恢复成功，得到 %d", recovered.Code)
	}
	var payload map[string]any
	if err := json.Unmarshal(recovered.Body.Bytes(), &payload); err != nil {
		t.Fatalf("成功响应应为 JSON: %v", err)
	}
	if !strings.Contains(recovered.Body.String(), `"task":"flaky"`) {
		t.Fatalf("响应应包含任务名: %s", recovered.Body.String())
	}
}
