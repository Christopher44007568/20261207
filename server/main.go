package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// Submission 是一次成功提交的历史记录。禁用控件不影响已经入库的历史。
type Submission struct {
	ID        string   `json:"id"`
	Title     string   `json:"title"`
	Tags      []string `json:"tags"`
	Locked    []string `json:"locked_tags"`
	CreatedAt string   `json:"created_at"`
}

type Store struct {
	mu          sync.Mutex
	submissions []Submission
}

type submitResponse struct {
	OK       bool       `json:"ok"`
	Reason   string     `json:"reason,omitempty"`
	Received any        `json:"received,omitempty"`
	Record   *Submission `json:"record,omitempty"`
}

var tagRe = regexp.MustCompile(`^[\p{L}\p{N}_-]{1,24}$`)

func validTag(tag string) bool { return tagRe.MatchString(tag) }

func splitTags(raw string) []string {
	out := []string{}
	for _, part := range strings.Split(raw, ",") {
		if t := strings.TrimSpace(part); t != "" {
			out = append(out, t)
		}
	}
	return out
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func main() {
	addr := flag.String("addr", ":8080", "监听地址")
	webDir := flag.String("web", filepath.Join("..", "web"), "静态文件目录")
	flag.Parse()

	store := &Store{}
	mux := http.NewServeMux()

	// 可复现样例：固定种子，每次请求返回完全一致的演示数据
	mux.HandleFunc("GET /api/sample", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"seed":    "tag-control-20261207",
			"title":   "可复现样例文章",
			"tags":    []string{"form-associated", "element-internals", "ime-safe"},
			"locked":  []string{"归档", "历史"},
			"note":    "固定种子数据，多次请求结果一致",
			"request": r.URL.Path,
		})
	})

	// 表单提交校验：无效值不能进入提交数据
	mux.HandleFunc("POST /api/submit", func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil {
			writeJSON(w, http.StatusBadRequest, submitResponse{
				OK:     false,
				Reason: "表单解析失败: " + err.Error(),
			})
			return
		}

		title := strings.TrimSpace(r.PostFormValue("title"))
		tags := splitTags(r.PostFormValue("tags"))
		locked := splitTags(r.PostFormValue("locked_tags"))

		received := map[string]any{
			"title":       title,
			"tags":        tags,
			"locked_tags": locked,
		}

		if utf8Len(title) < 2 {
			writeJSON(w, http.StatusUnprocessableEntity, submitResponse{
				OK: false, Reason: "title 至少需要 2 个字符", Received: received,
			})
			return
		}
		if len(tags) == 0 {
			writeJSON(w, http.StatusUnprocessableEntity, submitResponse{
				OK: false, Reason: "tags 不能为空（required）", Received: received,
			})
			return
		}
		if len(tags) > 10 {
			writeJSON(w, http.StatusUnprocessableEntity, submitResponse{
				OK: false, Reason: "tags 最多 10 个", Received: received,
			})
			return
		}
		seen := map[string]bool{}
		for _, tag := range tags {
			if !validTag(tag) {
				writeJSON(w, http.StatusUnprocessableEntity, submitResponse{
					OK:     false,
					Reason: fmt.Sprintf("无效标签 %q：仅允许 1-24 位字母、数字、下划线或连字符", tag),
					Received: received,
				})
				return
			}
			if seen[tag] {
				writeJSON(w, http.StatusUnprocessableEntity, submitResponse{
					OK: false, Reason: "重复标签: " + tag, Received: received,
				})
				return
			}
			seen[tag] = true
		}

		record := store.Add(title, tags, locked)
		writeJSON(w, http.StatusOK, submitResponse{
			OK: true, Received: received, Record: &record,
		})
	})

	// 提交历史：禁用状态不影响已提交历史
	mux.HandleFunc("GET /api/history", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"count":       len(store.List()),
			"submissions": store.List(),
		})
	})

	// 健康检查，供测试脚本使用
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	mux.Handle("GET /", http.FileServer(http.Dir(*webDir)))

	server := &http.Server{
		Addr:              *addr,
		Handler:           logRequests(mux),
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Printf("TagInput 演示服务启动: 监听 %s（默认访问 http://localhost%s）",
		*addr, strings.TrimPrefix(*addr, "127.0.0.1"))
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}

func (s *Store) Add(title string, tags, locked []string) Submission {
	s.mu.Lock()
	defer s.mu.Unlock()
	record := Submission{
		ID:        fmt.Sprintf("sub-%04d", len(s.submissions)+1),
		Title:     title,
		Tags:      append([]string(nil), tags...),
		Locked:    append([]string(nil), locked...),
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	s.submissions = append(s.submissions, record)
	return record
}

func (s *Store) List() []Submission {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := append([]Submission(nil), s.submissions...)
	sort.SliceStable(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func utf8Len(s string) int { return len([]rune(s)) }

func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		next.ServeHTTP(w, r)
		log.Printf("%s %s (%s)", r.Method, r.URL.RequestURI(), time.Since(start).Round(time.Millisecond))
	})
}
