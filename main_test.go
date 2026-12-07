package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestSampleEndpointIsDelayedAndLeavesDraftAlone(t *testing.T) {
	store := newPairStore()
	server := httptest.NewServer(newServer(store))
	defer server.Close()

	before, _ := store.get("pair-a")
	body := `{"draft":"这段内容只用于样例请求，不应写回草稿"}`
	start := time.Now()
	response, err := http.Post(server.URL+"/api/dialogs/sample", "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("sample status = %d", response.StatusCode)
	}
	var sample sampleResponse
	if err := json.NewDecoder(response.Body).Decode(&sample); err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(start); elapsed < 700*time.Millisecond {
		t.Fatalf("sample responded too quickly: %s", elapsed)
	}
	if !sample.DraftUntouched {
		t.Fatal("sample endpoint must report draft untouched")
	}
	after, _ := store.get("pair-a")
	if after.Draft != before.Draft {
		t.Fatalf("sample endpoint changed draft: %q -> %q", before.Draft, after.Draft)
	}
}

func TestDraftsAreIsolatedByObject(t *testing.T) {
	store := newPairStore()
	server := httptest.NewServer(newServer(store))
	defer server.Close()

	putDraft(t, server.URL, "pair-a", "A 的独立草稿")
	putDraft(t, server.URL, "pair-b", "B 的独立草稿")

	a := getPair(t, server.URL, "pair-a")
	b := getPair(t, server.URL, "pair-b")
	if a.Draft != "A 的独立草稿" {
		t.Fatalf("pair-a draft leaked or was overwritten: %q", a.Draft)
	}
	if b.Draft != "B 的独立草稿" {
		t.Fatalf("pair-b draft leaked or was overwritten: %q", b.Draft)
	}
	if a.Draft == b.Draft {
		t.Fatal("cross-object draft content was mixed")
	}
}

func TestRetryCreatesNewTaskForCurrentVersion(t *testing.T) {
	store := newPairStore()
	server := httptest.NewServer(newServer(store))
	defer server.Close()

	before := getPair(t, server.URL, "pair-a")
	oldTaskID := before.CurrentTask.ID
	oldVersion := before.Version
	concurrent := postJSON(t, server.URL+"/api/pairs/pair-a/concurrent", map[string]string{
		"summary": "另一个会话更新了对象版本",
	})
	var changed map[string]json.RawMessage
	if err := json.Unmarshal(concurrent, &changed); err != nil {
		t.Fatal(err)
	}
	var changedObject pairObject
	if err := json.Unmarshal(changed["object"], &changedObject); err != nil {
		t.Fatal(err)
	}
	if changedObject.Version != oldVersion+1 {
		t.Fatalf("concurrent version = %d, want %d", changedObject.Version, oldVersion+1)
	}
	if changedObject.CurrentTask == nil || changedObject.CurrentTask.ID != oldTaskID {
		t.Fatal("concurrent change should keep the current task running")
	}

	retryBody := map[string]any{
		"taskId":          oldTaskID,
		"expectedVersion": oldVersion,
		"draft":           "只有 pair-a 使用的新草稿",
	}
	retried := postJSON(t, server.URL+"/api/pairs/pair-a/retry", retryBody)
	var result struct {
		Object pairObject `json:"object"`
		Task   task       `json:"task"`
	}
	if err := json.Unmarshal(retried, &result); err != nil {
		t.Fatal(err)
	}
	if result.Task.ID == oldTaskID {
		t.Fatal("retry reused the old task ID")
	}
	if result.Task.Version != changedObject.Version {
		t.Fatalf("retry task version = %d, want current version %d", result.Task.Version, changedObject.Version)
	}
	if result.Task.ReplacesID != oldTaskID {
		t.Fatalf("replacesId = %q, want %q", result.Task.ReplacesID, oldTaskID)
	}
	if result.Object.Draft != retryBody["draft"] {
		t.Fatalf("retry draft = %q", result.Object.Draft)
	}
	if result.Object.CurrentTask == nil || result.Object.CurrentTask.ID != result.Task.ID {
		t.Fatal("retry result did not point at the new current task")
	}

	other := getPair(t, server.URL, "pair-b")
	if other.Draft == result.Object.Draft {
		t.Fatal("pair-a retry draft crossed into pair-b")
	}
}

func TestConcurrentHistoryIsAppendOnlyAndReadOnly(t *testing.T) {
	store := newPairStore()
	server := httptest.NewServer(newServer(store))
	defer server.Close()

	before := getPair(t, server.URL, "pair-a")
	postJSON(t, server.URL+"/api/pairs/pair-a/concurrent", map[string]string{
		"summary": "并发校验",
	})
	after := getPair(t, server.URL, "pair-a")
	if len(after.History) != len(before.History)+1 {
		t.Fatalf("history length = %d, want %d", len(after.History), len(before.History)+1)
	}
	for i, entry := range after.History {
		if !entry.ReadOnly {
			t.Fatalf("history[%d] is writable", i)
		}
		if i < len(before.History) && entry.ID != before.History[i].ID {
			t.Fatalf("existing history[%d] was rewritten", i)
		}
	}
	if after.CurrentTask == nil || after.CurrentTask.ID != before.CurrentTask.ID {
		t.Fatal("concurrent edit interrupted the current operation")
	}
}

func putDraft(t *testing.T, baseURL, id, draft string) {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"draft": draft})
	request, err := http.NewRequest(
		http.MethodPut,
		baseURL+"/api/pairs/"+id+"/draft",
		bytes.NewReader(body),
	)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("PUT draft status = %d", response.StatusCode)
	}
}

func getPair(t *testing.T, baseURL, id string) pairObject {
	t.Helper()
	response, err := http.Get(baseURL + "/api/pairs/" + id)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("GET pair status = %d", response.StatusCode)
	}
	var object pairObject
	if err := json.NewDecoder(response.Body).Decode(&object); err != nil {
		t.Fatal(err)
	}
	return object
}

func postJSON(t *testing.T, url string, payload any) []byte {
	t.Helper()
	body, _ := json.Marshal(payload)
	response, err := http.Post(url, "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("POST %s status = %d", url, response.StatusCode)
	}
	var result bytes.Buffer
	if _, err := result.ReadFrom(response.Body); err != nil {
		t.Fatal(err)
	}
	return result.Bytes()
}
