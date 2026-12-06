// 打印审批单预览 本地联调接口桩。
// 提供：版本化审批内容、打印预览结果、按记录隔离的草稿、
// 模块检查点回退（历史只读）、可注入的瞬时失败（用于前端重试探证）。
package main

import (
	"encoding/json"
	"log"
	"net/http"
	"strconv"
	"strings"
)

func main() {
	store := newStore()
	seed(store)

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/records", store.handleRecords)
	mux.HandleFunc("GET /api/records/{id}/content", store.handleContent)
	mux.HandleFunc("GET /api/records/{id}/draft", store.handleGetDraft)
	mux.HandleFunc("PUT /api/records/{id}/draft", store.handlePutDraft)
	mux.HandleFunc("POST /api/print-preview", store.handlePrintPreview)
	mux.HandleFunc("GET /api/module/checkpoints", store.handleCheckpoints)
	mux.HandleFunc("POST /api/module/rollback", store.handleRollback)
	mux.Handle("/", http.FileServer(http.Dir("../web")))

	addr := ":28090"
	log.Printf("approval stub listening on %s (web at http://localhost%s/)", addr, addr)
	log.Fatal(http.ListenAndServe(addr, logRequests(mux)))
}

func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			log.Printf("%s %s", r.Method, r.URL.Path)
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// maybeFail 依据请求头 X-Stub-Fail: <n> 注入前 n 次瞬时失败，
// 供前端验证失败重试。每个 failKey 独立计数。
func (s *store) maybeFail(w http.ResponseWriter, r *http.Request, failKey string) bool {
	n, _ := strconv.Atoi(r.Header.Get("X-Stub-Fail"))
	if n <= 0 {
		return false
	}
	s.mu.Lock()
	failed := s.failCounts[failKey]
	if failed < n {
		s.failCounts[failKey] = failed + 1
		s.mu.Unlock()
		log.Printf("inject transient failure %d/%d for %s", failed+1, n, failKey)
		writeErr(w, http.StatusInternalServerError, "injected transient failure")
		return true
	}
	s.mu.Unlock()
	return false
}
