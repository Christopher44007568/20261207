package main

import (
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

type executeRequest struct {
	Task           string          `json:"task"`
	Input          json.RawMessage `json:"input"`
	IdempotencyKey string          `json:"idempotencyKey"`
	Replay         bool            `json:"replay"`
}

type failureRequest struct {
	Task  string `json:"task"`
	Times int    `json:"times"`
}

func main() {
	addr := flag.String("addr", ":8080", "本地联调监听地址")
	webDir := flag.String("web", "", "静态工作台目录（默认仓库 web/）")
	flag.Parse()

	store := NewStore()
	mux := http.NewServeMux()
	mux.HandleFunc("/proxy/execute", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "only POST"})
			return
		}
		handleExecute(store, w, r)
	})
	mux.HandleFunc("/proxy/records", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"records": store.Records()})
	})
	mux.HandleFunc("/proxy/fail-next", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "only POST"})
			return
		}
		var req failureRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		if req.Times <= 0 {
			req.Times = 1
		}
		store.ArmFailure(req.Task, req.Times)
		writeJSON(w, http.StatusOK, map[string]string{"status": "armed"})
	})
	mux.HandleFunc("/proxy/reset", func(w http.ResponseWriter, r *http.Request) {
		store.Reset()
		writeJSON(w, http.StatusOK, map[string]string{"status": "reset"})
	})

	dir := *webDir
	if dir == "" {
		dir = defaultWebDir()
	}
	mux.Handle("/", http.FileServer(http.Dir(dir)))

	log.Printf("异步任务联调代理监听 %s，静态目录 %s", *addr, dir)
	log.Fatal(http.ListenAndServe(*addr, mux))
}

func handleExecute(store *Store, w http.ResponseWriter, r *http.Request) {
	var req executeRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	input := string(req.Input)

	// 回放模式：直接返回历史成功结果，并记录一条 replay。
	if req.Replay {
		if entry, ok := store.LookupReplay(req.Task, input); ok {
			store.AppendRecord(CallRecord{
				Task: req.Task, Input: input, IdempotencyKey: req.IdempotencyKey,
				Mode: "replay", Status: entry.Status, Response: entry.Response,
			})
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(entry.Status)
			_, _ = w.Write([]byte(entry.Response))
			return
		}
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "没有可回放的历史结果"})
		return
	}

	// 幂等防护：同一幂等键的重试直接回放首次结果，不重复执行副作用。
	if req.IdempotencyKey != "" {
		if entry, first := store.FirstExecution(req.IdempotencyKey); !first {
			store.AppendRecord(CallRecord{
				Task: req.Task, Input: input, IdempotencyKey: req.IdempotencyKey,
				Mode: "duplicate-blocked", Status: entry.Status, Response: entry.Response,
			})
			w.Header().Set("X-Idempotent-Replay", "1")
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(entry.Status)
			_, _ = w.Write([]byte(entry.Response))
			return
		}
	}

	// 模拟真实异步执行（含可编排的失败）。
	if store.ConsumeFailure(req.Task) {
		body := `{"error":"模拟执行失败，可触发失败重算"}`
		store.AppendRecord(CallRecord{
			Task: req.Task, Input: input, IdempotencyKey: req.IdempotencyKey,
			Mode: "failure", Status: http.StatusInternalServerError, Response: body,
		})
		writeJSON(w, http.StatusInternalServerError, json.RawMessage(body))
		return
	}

	payload := map[string]any{
		"task": req.Task,
		"echo": json.RawMessage(input),
		"at":   time.Now().Format(time.RFC3339Nano),
	}
	raw, _ := json.Marshal(payload)
	body := string(raw)

	store.AppendRecord(CallRecord{
		Task: req.Task, Input: input, IdempotencyKey: req.IdempotencyKey,
		Mode: "execute", Status: http.StatusOK, Response: body,
	})
	store.SaveReplay(req.Task, input, http.StatusOK, body)
	if req.IdempotencyKey != "" {
		store.SaveIdempotency(req.IdempotencyKey, http.StatusOK, body)
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(body))
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func defaultWebDir() string {
	exe, err := os.Getwd()
	if err != nil {
		return "web"
	}
	candidate := filepath.Join(exe, "web")
	if _, err := os.Stat(candidate); err == nil {
		return candidate
	}
	return filepath.Join(filepath.Dir(exe), "web")
}
