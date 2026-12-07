package arbapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"localarbiter/internal/arbapi"
)

type testEnv struct {
	t      *testing.T
	server *httptest.Server
	svc    *arbapi.Service
	client *http.Client
}

func newTestEnv(t *testing.T, webDir string) *testEnv {
	t.Helper()
	svc := arbapi.NewService()
	h := arbapi.NewServer(svc, webDir)
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return &testEnv{t: t, server: srv, svc: svc, client: &http.Client{Timeout: 10 * time.Second}}
}

func (e *testEnv) post(path string, body any) arbapi.Envelope {
	e.t.Helper()
	var rdr *bytes.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			e.t.Fatalf("marshal body: %v", err)
		}
		rdr = bytes.NewReader(b)
	} else {
		rdr = bytes.NewReader(nil)
	}
	req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, e.server.URL+path, rdr)
	if err != nil {
		e.t.Fatalf("new request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := e.client.Do(req)
	if err != nil {
		e.t.Fatalf("post %s: %v", path, err)
	}
	defer resp.Body.Close()
	var env arbapi.Envelope
	if err := json.NewDecoder(resp.Body).Decode(&env); err != nil {
		e.t.Fatalf("decode envelope: %v", err)
	}
	return env
}

func (e *testEnv) get(path string) arbapi.Envelope {
	e.t.Helper()
	resp, err := e.client.Get(e.server.URL + path)
	if err != nil {
		e.t.Fatalf("get %s: %v", path, err)
	}
	defer resp.Body.Close()
	var env arbapi.Envelope
	if err := json.NewDecoder(resp.Body).Decode(&env); err != nil {
		e.t.Fatalf("decode envelope: %v", err)
	}
	return env
}

func writeReq(requestID string, version int64, target, kind, content string, base int64) map[string]any {
	return map[string]any{
		"requestId":      requestID,
		"requestVersion": version,
		"target":         target,
		"kind":           kind,
		"priority":       "high",
		"content":        content,
		"baseVersion":    base,
		"tabId":          "tab-test",
	}
}

func TestHealthAndTargets(t *testing.T) {
	env := newTestEnv(t, "")

	resp, err := env.client.Get(env.server.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var health map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&health); err != nil {
		t.Fatal(err)
	}
	if health["service"] != "localdb-arbitration" || health["ok"] != true {
		t.Fatalf("unexpected health payload: %v", health)
	}

	got := env.get("/api/targets")
	if !got.OK || got.Kind != arbapi.KindTargets || got.Version != arbapi.ProtocolVersion {
		t.Fatalf("bad targets envelope: %+v", got)
	}
	var payload struct {
		Targets []arbapi.TargetView           `json:"targets"`
		Faults  map[string]arbapi.FaultConfig `json:"faults"`
	}
	if err := json.Unmarshal(got.Payload, &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Targets) < 4 {
		t.Fatalf("expected seeded targets, got %d", len(payload.Targets))
	}
	var meeting *arbapi.TargetView
	for i := range payload.Targets {
		if payload.Targets[i].Target == "notes/meeting" {
			meeting = &payload.Targets[i]
		}
	}
	if meeting == nil || meeting.Fault.Mode != arbapi.FaultRetryable || meeting.Fault.FailFirstN != 2 {
		t.Fatalf("seeded meeting fault missing: %+v", meeting)
	}
}

func TestReadAndWriteVersionedPayload(t *testing.T) {
	env := newTestEnv(t, "")

	read := env.post("/api/ops/execute", writeReq("req-read-1", 7, "notes/daily", "read", "", 1))
	if !read.OK || read.Kind != arbapi.KindReadResult || read.RequestVersion != 7 {
		t.Fatalf("bad read envelope: %+v", read)
	}
	if read.ServedVersion != 1 {
		t.Fatalf("read served version = %d, want 1", read.ServedVersion)
	}
	var rp struct {
		Record arbapi.Record `json:"record"`
	}
	if err := json.Unmarshal(read.Payload, &rp); err != nil {
		t.Fatal(err)
	}
	if rp.Record.Target != "notes/daily" || rp.Record.LockVersion != 1 {
		t.Fatalf("bad read record: %+v", rp.Record)
	}

	write := env.post("/api/ops/execute", writeReq("req-write-1", 8, "notes/daily", "write", "新的高优先级保存内容", 1))
	if !write.OK || write.Kind != arbapi.KindWriteResult || write.RequestVersion != 8 {
		t.Fatalf("bad write envelope: %+v", write)
	}
	if write.ServedVersion != 2 {
		t.Fatalf("write served version = %d, want 2", write.ServedVersion)
	}
	var wp struct {
		Record arbapi.Record `json:"record"`
	}
	if err := json.Unmarshal(write.Payload, &wp); err != nil {
		t.Fatal(err)
	}
	if wp.Record.Content != "新的高优先级保存内容" || wp.Record.WriterTab != "tab-test" {
		t.Fatalf("write record not applied: %+v", wp.Record)
	}

	// The structured payload must be retrievable by op id.
	status := env.get("/api/ops/req-write-1")
	if status.Kind != arbapi.KindOpStatus || !status.OK {
		t.Fatalf("bad op status: %+v", status)
	}
}

func TestIdempotentReplayDoesNotDuplicateWrite(t *testing.T) {
	env := newTestEnv(t, "")
	body := writeReq("req-idem-1", 1, "project/plan", "write", "幂等写入", 1)

	first := env.post("/api/ops/execute", body)
	if !first.OK || first.ServedVersion != 2 {
		t.Fatalf("first write failed: %+v", first)
	}
	// Retry with the SAME request id (e.g. network retry / double click).
	second := env.post("/api/ops/execute", body)
	if !second.OK || second.ServedVersion != 2 {
		t.Fatalf("replay should return cached v2: %+v", second)
	}
	var p struct {
		Record arbapi.Record `json:"record"`
		Replay bool          `json:"replay"`
	}
	if err := json.Unmarshal(second.Payload, &p); err != nil {
		t.Fatal(err)
	}
	if !p.Replay {
		t.Fatal("replay envelope should mark replay=true")
	}

	targets := env.get("/api/targets")
	var tp struct {
		Targets []arbapi.TargetView `json:"targets"`
	}
	if err := json.Unmarshal(targets.Payload, &tp); err != nil {
		t.Fatal(err)
	}
	for _, tv := range tp.Targets {
		if tv.Target == "project/plan" && tv.LockVersion != 2 {
			t.Fatalf("duplicate write applied: lockVersion=%d want 2", tv.LockVersion)
		}
	}
}

func TestRetryableFaultsThenSuccessSameRequestID(t *testing.T) {
	env := newTestEnv(t, "")
	// notes/meeting is seeded with retryable failFirstN=2.
	body := writeReq("req-retry-1", 3, "notes/meeting", "write", "重试后成功", 1)

	f1 := env.post("/api/ops/execute", body)
	if f1.OK || f1.Kind != arbapi.KindError || f1.Error == nil || !f1.Error.Retryable || f1.Error.Code != arbapi.CodeWriteFailed {
		t.Fatalf("first attempt should be retryable failure: %+v", f1)
	}
	f2 := env.post("/api/ops/execute", body)
	if f2.OK || f2.Error == nil || !f2.Error.Retryable {
		t.Fatalf("second attempt should still fail: %+v", f2)
	}
	ok := env.post("/api/ops/execute", body)
	if !ok.OK || ok.Kind != arbapi.KindWriteResult || ok.ServedVersion != 2 {
		t.Fatalf("third attempt should succeed: %+v", ok)
	}
	// A later retry replays the successful result instead of writing again.
	replay := env.post("/api/ops/execute", body)
	if !replay.OK || replay.ServedVersion != 2 {
		t.Fatalf("post-success retry must be idempotent: %+v", replay)
	}
}

func TestVersionConflictRejected(t *testing.T) {
	env := newTestEnv(t, "")
	conflict := env.post("/api/ops/execute", writeReq("req-ver-1", 1, "notes/daily", "write", "陈旧基准", 999))
	if conflict.OK || conflict.Error == nil || conflict.Error.Code != arbapi.CodeVersionConflict {
		t.Fatalf("expected version_conflict, got %+v", conflict)
	}
	if conflict.Error.CurrentVersion != 1 {
		t.Fatalf("currentVersion = %d want 1", conflict.Error.CurrentVersion)
	}
}

func TestBadRequestAndUnknownOp(t *testing.T) {
	env := newTestEnv(t, "")
	noID := env.post("/api/ops/execute", map[string]any{"target": "x", "kind": "read"})
	if noID.OK || noID.Error == nil || noID.Error.Code != arbapi.CodeBadRequest {
		t.Fatalf("expected bad_request for missing requestId: %+v", noID)
	}
	unknown := env.get("/api/ops/does-not-exist")
	if unknown.OK || unknown.Error == nil || unknown.Error.Code != arbapi.CodeNotFound {
		t.Fatalf("expected not_found: %+v", unknown)
	}
}

func TestStaticPanelServed(t *testing.T) {
	webDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(webDir, "index.html"), []byte("<!doctype html><title>panel</title>"), 0o644); err != nil {
		t.Fatal(err)
	}
	env := newTestEnv(t, webDir)
	resp, err := env.client.Get(env.server.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	buf := make([]byte, 0, 256)
	tmp := make([]byte, 256)
	for {
		n, err := resp.Body.Read(tmp)
		buf = append(buf, tmp[:n]...)
		if err != nil || len(buf) > 256 {
			break
		}
	}
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(buf), "panel") {
		t.Fatalf("static index not served: status=%d body=%s", resp.StatusCode, buf)
	}
}

func TestFaultsUpdate(t *testing.T) {
	env := newTestEnv(t, "")
	upd := env.post("/api/faults", map[string]any{
		"target": "notes/daily",
		"config": map[string]any{"mode": "slow", "slowMs": 1200},
	})
	if !upd.OK {
		t.Fatalf("fault update failed: %+v", upd)
	}
	faults := env.get("/api/faults")
	var m map[string]arbapi.FaultConfig
	if err := json.Unmarshal(faults.Payload, &m); err != nil {
		t.Fatal(err)
	}
	if m["notes/daily"].Mode != arbapi.FaultSlow || m["notes/daily"].SlowMS != 1200 {
		t.Fatalf("fault not persisted: %+v", m["notes/daily"])
	}
}

func TestIdentityHeartbeatAndRelease(t *testing.T) {
	env := newTestEnv(t, "")
	hb := env.post("/api/identities/heartbeat", map[string]any{"tabId": "tab-a", "targets": []string{"notes/daily"}})
	if !hb.OK {
		t.Fatalf("heartbeat failed: %+v", hb)
	}
	rel := env.post("/api/identities/release", map[string]any{"tabId": "tab-a"})
	if !rel.OK {
		t.Fatalf("release failed: %+v", rel)
	}
	ids := env.get("/api/identities")
	var payload struct {
		Identities []arbapi.Identity `json:"identities"`
	}
	if err := json.Unmarshal(ids.Payload, &payload); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, id := range payload.Identities {
		if id.TabID == "tab-a" && id.State == "released" {
			found = true
		}
	}
	if !found {
		t.Fatalf("released identity missing: %+v", payload.Identities)
	}
}

func TestCancelIsIndependentPerOperation(t *testing.T) {
	env := newTestEnv(t, "")
	// Slow target for the op we will cancel.
	env.post("/api/faults", map[string]any{
		"target": "slow/target",
		"config": map[string]any{"mode": "slow", "slowMs": 2000},
	})

	cancelBody := writeReq("op-cancel-me", 100, "slow/target", "write", "will be cancelled", 1)
	cancelBody["opId"] = "op-cancel-me"

	type execResult struct {
		env arbapi.Envelope
		err error
	}
	done := make(chan execResult, 1)
	go func() {
		b, _ := json.Marshal(cancelBody)
		req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, env.server.URL+"/api/ops/execute", bytes.NewReader(b))
		if err != nil {
			done <- execResult{err: err}
			return
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := env.client.Do(req)
		if err != nil {
			done <- execResult{err: err}
			return
		}
		defer resp.Body.Close()
		var e arbapi.Envelope
		err = json.NewDecoder(resp.Body).Decode(&e)
		done <- execResult{env: e, err: err}
	}()

	// Wait until the op is registered as running.
	deadline := time.Now().Add(3 * time.Second)
	var op arbapi.Op
	for time.Now().Before(deadline) {
		st := env.get("/api/ops/op-cancel-me")
		var p arbapi.Op
		if json.Unmarshal(st.Payload, &p) == nil && p.Status == arbapi.OpRunning {
			op = p
			break
		}
		time.Sleep(40 * time.Millisecond)
	}
	if op.ID == "" {
		t.Fatal("cancelable op never reached running state")
	}

	ack := env.post("/api/ops/op-cancel-me/cancel", nil)
	if !ack.OK || ack.Kind != arbapi.KindCancelAck {
		t.Fatalf("cancel ack bad: %+v", ack)
	}

	select {
	case res := <-done:
		if res.err != nil {
			t.Fatalf("execute returned error: %v", res.err)
		}
		if res.env.Kind != arbapi.KindCanceled || res.env.OK {
			t.Fatalf("expected canceled envelope, got %+v", res.env)
		}
		if res.env.Error == nil || res.env.Error.Code != arbapi.CodeCanceled {
			t.Fatalf("canceled envelope missing cancel error: %+v", res.env)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("canceled execute did not return in time")
	}

	// The canceled write must not have been applied.
	targets := env.get("/api/targets")
	var tp struct {
		Targets []arbapi.TargetView `json:"targets"`
	}
	if err := json.Unmarshal(targets.Payload, &tp); err != nil {
		t.Fatal(err)
	}
	for _, tv := range tp.Targets {
		if tv.Target == "slow/target" && tv.LockVersion != 1 {
			t.Fatalf("canceled operation mutated record: rev=%d", tv.LockVersion)
		}
	}

	// A different operation on a healthy target must succeed independently.
	other := env.post("/api/ops/execute", writeReq("op-other-ok", 101, "notes/daily", "write", "独立操作不受影响", 1))
	if !other.OK || other.Kind != arbapi.KindWriteResult || other.ServedVersion != 2 {
		t.Fatalf("independent op should succeed: %+v", other)
	}
}

func TestListOpsContainsOperations(t *testing.T) {
	env := newTestEnv(t, "")
	env.post("/api/ops/execute", writeReq(fmt.Sprintf("req-list-%d", time.Now().UnixNano()), 1, "notes/daily", "read", "", 1))
	list := env.get("/api/ops")
	if list.Kind != arbapi.KindOps || !list.OK {
		t.Fatalf("bad ops list: %+v", list)
	}
	var p struct {
		Operations []arbapi.Op `json:"operations"`
		Count      int         `json:"count"`
	}
	if err := json.Unmarshal(list.Payload, &p); err != nil {
		t.Fatal(err)
	}
	if p.Count == 0 || len(p.Operations) == 0 {
		t.Fatal("expected at least one op in list")
	}
}
