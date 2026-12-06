// Command draftmock is a local API simulator for testing the cross-tab
// draft coordination module. It adds configurable latency to every
// response and preserves draft metadata (version, author, timestamps,
// history) so the client can exercise conflict and recovery paths.
package main

import (
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// DraftVersion is one immutable snapshot of a draft.
type DraftVersion struct {
	Version   int64  `json:"version"`
	Content   string `json:"content"`
	UpdatedBy string `json:"updatedBy"`
	UpdatedAt string `json:"updatedAt"`
}

// Draft is the current state plus preserved metadata/history.
type Draft struct {
	ID      string         `json:"id"`
	Current DraftVersion   `json:"current"`
	History []DraftVersion `json:"history"`
}

type store struct {
	mu     sync.Mutex
	drafts map[string]*Draft
}

func newStore() *store {
	s := &store{drafts: map[string]*Draft{}}
	s.drafts["welcome"] = &Draft{
		ID: "welcome",
		Current: DraftVersion{
			Version:   1,
			Content:   "# 跨标签页草稿协调演示\n\n在多个标签页中打开本页面，观察编辑锁、只读原因、接管申请与冲突差异展示。\n",
			UpdatedBy: "server",
			UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		},
	}
	return s
}

func (s *store) get(id string) (Draft, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, ok := s.drafts[id]
	if !ok {
		return Draft{}, false
	}
	cp := *d
	cp.History = append([]DraftVersion(nil), d.History...)
	return cp, true
}

// latencyMiddleware sleeps before serving, simulating a slow network.
// Delay comes from the X-Mock-Latency header / ?latency= query (ms),
// falling back to the server default.
func latencyMiddleware(defaultMs int, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ms := defaultMs
		raw := r.Header.Get("X-Mock-Latency")
		if raw == "" {
			raw = r.URL.Query().Get("latency")
		}
		if raw != "" {
			if v, err := strconv.Atoi(raw); err == nil && v >= 0 {
				ms = v
			}
		}
		if ms > 0 {
			time.Sleep(time.Duration(ms) * time.Millisecond)
		}
		next.ServeHTTP(w, r)
	})
}

type server struct {
	store *store
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, If-Version-Match, X-Author, X-Mock-Latency")
	w.Header().Set("Access-Control-Allow-Methods", "GET, PUT, OPTIONS")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (s *server) handleDraft(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/drafts/")
	id = strings.TrimSuffix(id, "/history")
	if id == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "missing draft id"})
		return
	}
	switch r.Method {
	case http.MethodOptions:
		writeJSON(w, http.StatusNoContent, nil)
	case http.MethodGet:
		d, ok := s.store.get(id)
		if !ok {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "draft not found"})
			return
		}
		if strings.HasSuffix(r.URL.Path, "/history") {
			writeJSON(w, http.StatusOK, map[string]any{"id": d.ID, "history": d.History})
			return
		}
		writeJSON(w, http.StatusOK, d)
	case http.MethodPut:
		var body struct {
			Content string `json:"content"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
			return
		}
		expect, err := strconv.ParseInt(r.Header.Get("If-Version-Match"), 10, 64)
		if err != nil {
			writeJSON(w, http.StatusPreconditionRequired, map[string]string{"error": "If-Version-Match header required"})
			return
		}
		author := r.Header.Get("X-Author")
		if author == "" {
			author = "anonymous"
		}
		d, ok := s.store.put(id, body.Content, author, expect)
		if !ok {
			// Version conflict: return the authoritative state so the
			// client can show a diff; the stale write is discarded.
			writeJSON(w, http.StatusConflict, map[string]any{
				"error":  "version conflict",
				"server": d,
			})
			return
		}
		writeJSON(w, http.StatusOK, d)
	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	}
}

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	latency := flag.Int("latency", 300, "default response latency in ms")
	webDir := flag.String("web", "../web", "directory of static web assets")
	flag.Parse()

	s := &server{store: newStore()}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/drafts/", s.handleDraft)
	mux.Handle("/", http.FileServer(http.Dir(*webDir)))

	log.Printf("draft mock server listening on %s (default latency %dms, web dir %s)", *addr, *latency, *webDir)
	log.Fatal(http.ListenAndServe(*addr, latencyMiddleware(*latency, mux)))
}

// put applies a compare-and-swap on the version. On mismatch it returns
// the current server state so the client can render a diff instead of
// blindly overwriting newer content.
func (s *store) put(id, content, author string, expectVersion int64) (Draft, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, ok := s.drafts[id]
	if !ok {
		d = &Draft{ID: id, Current: DraftVersion{Version: 0}}
		s.drafts[id] = d
	}
	if d.Current.Version != expectVersion {
		cp := *d
		cp.History = append([]DraftVersion(nil), d.History...)
		return cp, false
	}
	d.History = append(d.History, d.Current)
	d.Current = DraftVersion{
		Version:   expectVersion + 1,
		Content:   content,
		UpdatedBy: author,
		UpdatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	cp := *d
	cp.History = append([]DraftVersion(nil), d.History...)
	return cp, true
}
