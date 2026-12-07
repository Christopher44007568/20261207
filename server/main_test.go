package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func newTestServer(t *testing.T) http.Handler {
	t.Helper()
	store := &Store{}
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/sample", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"seed":  "tag-control-20261207",
			"title": "可复现样例文章",
			"tags":  []string{"form-associated", "element-internals", "ime-safe"},
			"locked": []string{"归档", "历史"},
		})
	})

	mux.HandleFunc("POST /api/submit", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		title := strings.TrimSpace(r.PostFormValue("title"))
		tags := splitTags(r.PostFormValue("tags"))
		locked := splitTags(r.PostFormValue("locked_tags"))
		received := map[string]any{"title": title, "tags": tags, "locked_tags": locked}

		if utf8Len(title) < 2 {
			writeJSON(w, http.StatusUnprocessableEntity, submitResponse{OK: false, Reason: "title 至少需要 2 个字符", Received: received})
			return
		}
		if len(tags) == 0 {
			writeJSON(w, http.StatusUnprocessableEntity, submitResponse{OK: false, Reason: "tags 不能为空（required）", Received: received})
			return
		}
		for _, tag := range tags {
			if !validTag(tag) {
				writeJSON(w, http.StatusUnprocessableEntity, submitResponse{
					OK: false, Reason: "无效标签 " + tag, Received: received,
				})
				return
			}
		}
		record := store.Add(title, tags, locked)
		writeJSON(w, http.StatusOK, submitResponse{OK: true, Received: received, Record: &record})
	})

	mux.HandleFunc("GET /api/history", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"count": len(store.List()), "submissions": store.List()})
	})
	return mux
}

func postForm(t *testing.T, handler http.Handler, form url.Values) (int, submitResponse) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/submit",
		strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	var resp submitResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &resp)
	return rec.Code, resp
}

func TestSampleIsReproducible(t *testing.T) {
	handler := newTestServer(t)
	bodies := []string{}
	for range 3 {
		req := httptest.NewRequest(http.MethodGet, "/api/sample", nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("状态码 = %d", rec.Code)
		}
		bodies = append(bodies, rec.Body.String())
	}
	if bodies[0] != bodies[1] || bodies[1] != bodies[2] {
		t.Fatalf("样例不可复现: %v", bodies)
	}
	if !strings.Contains(bodies[0], "tag-control-20261207") {
		t.Fatalf("缺少固定种子: %s", bodies[0])
	}
}

func TestSubmitRejectsInvalidValuesWithReason(t *testing.T) {
	handler := newTestServer(t)
	cases := []struct {
		name string
		form url.Values
		want string
	}{
		{"标题过短", url.Values{"title": {"x"}, "tags": {"ok"}}, "title"},
		{"空标签", url.Values{"title": {"标题"}, "tags": {""}}, "tags 不能为空"},
		{"非法字符标签", url.Values{"title": {"标题"}, "tags": {"bad tag!"}}, "无效标签"},
		{"超长标签", url.Values{"title": {"标题"}, "tags": {strings.Repeat("a", 25)}}, "无效标签"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			status, resp := postForm(t, handler, tc.form)
			if status != http.StatusUnprocessableEntity || resp.OK {
				t.Fatalf("期望 422 且 ok=false, 得到 %d %+v", status, resp)
			}
			if !strings.Contains(resp.Reason, tc.want) {
				t.Fatalf("原因 %q 不包含 %q", resp.Reason, tc.want)
			}
		})
	}
}

func TestSubmitAcceptsValidAndKeepsHistory(t *testing.T) {
	handler := newTestServer(t)
	form := url.Values{
		"title":       {"有效标题"},
		"tags":        {"go,form,ime"},
		"locked_tags": {"归档,历史"},
	}
	status, resp := postForm(t, handler, form)
	if status != http.StatusOK || !resp.OK || resp.Record == nil {
		t.Fatalf("提交失败: %d %+v", status, resp)
	}
	if len(resp.Record.Tags) != 3 || resp.Record.Locked[0] != "归档" {
		t.Fatalf("入库数据错误: %+v", resp.Record)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/history", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	body := rec.Body.String()
	if !strings.Contains(body, `"sub-0001"`) || !strings.Contains(body, `归档`) {
		t.Fatalf("历史记录未保留: %s", rec.Body.String())
	}
}

func TestTagValidationRules(t *testing.T) {
	valid := []string{"a", "tag-1", "中文标签", "ABC_xyz", "Ünïcode_2"}
	invalid := []string{"", "  ", "has space", "dot.name", "emoji😀", strings.Repeat("x", 25)}
	for _, tag := range valid {
		if !validTag(tag) {
			t.Errorf("应合法却被拒绝: %q", tag)
		}
	}
	for _, tag := range invalid {
		if validTag(tag) {
			t.Errorf("应非法却被接受: %q", tag)
		}
	}
}
