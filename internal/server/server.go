package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"longlist/internal/catalog"
	"longlist/internal/slicesched"
)

type Server struct {
	catalog   *catalog.Catalog
	scheduler *slicesched.Scheduler
	startedAt time.Time
}

func New(cat *catalog.Catalog, scheduler *slicesched.Scheduler) *Server {
	return &Server{
		catalog:   cat,
		scheduler: scheduler,
		startedAt: time.Now().UTC(),
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.health)
	mux.HandleFunc("GET /api/meta", s.meta)
	mux.HandleFunc("GET /api/records", s.records)
	mux.HandleFunc("GET /api/scheduler", s.schedulerSnapshot)
	mux.HandleFunc("GET /api/scheduler/differences", s.schedulerDifferences)
	return s.recoverPanic(mux)
}

func (s *Server) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"service":   "long-list-slice-scheduler",
		"startedAt": s.startedAt,
	})
}

func (s *Server) meta(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"title":     "长列表切片调度器",
		"sliceSize": catalog.DefaultSliceSize,
		"rowHeight": 46,
		"overscan":  260,
		"pages":     s.catalog.Pages(),
	})
}

func (s *Server) records(w http.ResponseWriter, r *http.Request) {
	requestID := r.URL.Query().Get("requestId")
	if requestID == "" || len(requestID) > 80 {
		requestID = newRequestID()
	}
	source := cleanSource(r.URL.Query().Get("source"))
	pageID := strings.TrimSpace(r.URL.Query().Get("page"))
	start, err := parseInt(r.URL.Query().Get("start"), "start")
	if err != nil {
		s.writeSliceError(w, r, requestID, source, pageID, start, -1, "invalid_start", err.Error(), 0)
		return
	}
	limit, err := parseInt(r.URL.Query().Get("limit"), "limit")
	if err != nil {
		s.writeSliceError(w, r, requestID, source, pageID, start, -1, "invalid_limit", err.Error(), 0)
		return
	}
	page, ok := s.catalog.FindPage(pageID)
	if !ok {
		reason := fmt.Sprintf("未知页面 %q；可用页面: %s", pageID, pageIDs(s.catalog.Pages()))
		s.writeSliceError(w, r, requestID, source, pageID, start, limit, "unknown_page", reason, 0)
		return
	}
	if start < 0 || start >= page.Total {
		reason := fmt.Sprintf("start=%d 超出页面 %q 的范围 [0,%d)", start, pageID, page.Total)
		s.writeSliceError(w, r, requestID, source, pageID, start, limit, "invalid_range", reason, 0)
		return
	}
	if limit < 1 || limit > 500 {
		reason := fmt.Sprintf("limit=%d 超出允许范围 [1,500]", limit)
		s.writeSliceError(w, r, requestID, source, pageID, start, limit, "invalid_limit", reason, 0)
		return
	}
	fault := ""
	if r.URL.Query().Get("injectError") == "1" {
		fault = fmt.Sprintf("后端按演示开关注入异常（页面 %s，起始行 %d，来源 %s）", pageID, start, source)
	}

	coordinate := slicesched.Coordinate{
		Page:  pageID,
		Slice: start / catalog.DefaultSliceSize,
		Start: start,
		End:   min(start+limit, page.Total) - 1,
	}
	result, callErr := s.scheduler.Submit(r.Context(), slicesched.Request{
		RequestID: requestID,
		Source:    source,
		Page:      pageID,
		Start:     start,
		Limit:     limit,
		Fault:     fault,
	})
	if callErr != nil {
		var schedulerErr *slicesched.Error
		if errors.As(callErr, &schedulerErr) {
			s.writeSliceError(w, r, requestID, source, pageID, start, limit, schedulerErr.Code, schedulerErr.Reason, schedulerErr.CallOrder)
			return
		}
		s.writeSliceError(w, r, requestID, source, pageID, start, limit, "scheduler_error", callErr.Error(), result.CallOrder)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"page":        pageID,
		"start":       start,
		"end":         coordinate.End,
		"slice":       coordinate.Slice,
		"limit":       limit,
		"total":       page.Total,
		"source":      source,
		"requestId":   requestID,
		"callOrder":   result.CallOrder,
		"recordCount": len(result.Records),
		"records":     result.Records,
	})
}

func (s *Server) schedulerSnapshot(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"snapshot": s.scheduler.Snapshot(),
	})
}

func (s *Server) schedulerDifferences(w http.ResponseWriter, _ *http.Request) {
	snapshot := s.scheduler.Snapshot()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                 true,
		"scheduler":          snapshot.Scheduler,
		"differences":        snapshot.Differences,
		"pending":            snapshot.Pending,
		"pendingDifferences": snapshot.PendingDifferences,
	})
}

func (s *Server) writeSliceError(
	w http.ResponseWriter,
	r *http.Request,
	requestID, source, pageID string,
	start, limit int,
	code, reason string,
	callOrder int64,
) {
	coordinate := map[string]any{
		"page":  pageID,
		"start": start,
		"end":   start + max(limit, 0) - 1,
	}
	if start >= 0 {
		coordinate["slice"] = start / catalog.DefaultSliceSize
	}
	status := http.StatusBadRequest
	if code == "slice_failed" {
		status = http.StatusInternalServerError
	}
	writeJSON(w, status, map[string]any{
		"ok":         false,
		"requestId":  requestID,
		"source":     source,
		"coordinate": coordinate,
		"callOrder":  callOrder,
		"error": map[string]any{
			"code":   code,
			"reason": reason,
		},
	})
}

func (s *Server) recoverPanic(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if recovered := recover(); recovered != nil {
				log.Printf("panic serving %s %s: %v", r.Method, r.URL.Path, recovered)
				writeJSON(w, http.StatusInternalServerError, map[string]any{
					"ok": false,
					"error": map[string]any{
						"code":   "internal_error",
						"reason": fmt.Sprintf("请求处理异常: %v", recovered),
					},
				})
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Printf("encode response: %v", err)
	}
}

func parseInt(value, field string) (int, error) {
	if value == "" {
		return 0, fmt.Errorf("%s 不能为空", field)
	}
	parsed, err := strconv.Atoi(value)
	if err != nil {
		return 0, fmt.Errorf("%s=%q 不是整数", field, value)
	}
	return parsed, nil
}

func cleanSource(source string) string {
	source = strings.TrimSpace(source)
	if source == "" {
		return "unknown"
	}
	if len(source) > 40 {
		return source[:40]
	}
	return source
}

func pageIDs(pages []catalog.Page) string {
	ids := make([]string, 0, len(pages))
	for _, page := range pages {
		ids = append(ids, page.ID)
	}
	return strings.Join(ids, ", ")
}

func newRequestID() string {
	return fmt.Sprintf("req-%d", time.Now().UnixNano())
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func max(a, b int) int {
	if a > b {
		return a
	}
	return b
}
