package pcvm

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// Server exposes the manager over HTTP for replay tooling and the console.
type Server struct {
	mgr *Manager
}

// NewMux builds the HTTP router with all replay and management endpoints.
func NewMux(mgr *Manager) *http.ServeMux {
	s := &Server{mgr: mgr}
	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", s.handleHealth)
	mux.HandleFunc("GET /api/biz", s.handleListBiz)
	mux.HandleFunc("GET /api/samples/{bizId}", s.handleSample)
	mux.HandleFunc("GET /api/replay/{bizId}", s.handleSample)

	mux.HandleFunc("GET /api/pages", s.handleGetPages)
	mux.HandleFunc("POST /api/pages/revalidate", s.handleRevalidatePage)

	mux.HandleFunc("POST /api/versions/advance", s.handleAdvanceVersion)
	mux.HandleFunc("POST /api/versions/reset", s.handleResetScenario)

	mux.HandleFunc("POST /api/cache/invalidate", s.handleInvalidate)
	mux.HandleFunc("POST /api/cache/clear", s.handleClearCache)
	mux.HandleFunc("GET /api/cache", s.handleListCache)

	mux.HandleFunc("GET /api/drafts", s.handleGetDraft)
	mux.HandleFunc("PUT /api/drafts", s.handleSaveDraft)
	mux.HandleFunc("DELETE /api/drafts", s.handleDeleteDraft)

	mux.HandleFunc("POST /api/batches", s.handleStartBatch)
	mux.HandleFunc("GET /api/batches", s.handleListBatches)
	mux.HandleFunc("GET /api/batches/{id}", s.handleGetBatch)
	mux.HandleFunc("POST /api/batches/{id}/receipt", s.handleDeliverReceipt)

	mux.HandleFunc("POST /api/checkpoints", s.handleCreateCheckpoint)
	mux.HandleFunc("GET /api/checkpoints", s.handleListCheckpoints)
	mux.HandleFunc("POST /api/checkpoints/{id}/rollback", s.handleRollbackCheckpoint)
	mux.HandleFunc("POST /api/checkpoints/clear", s.handleClearCheckpoint)

	return mux
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "service": "pcvm"})
}

func (s *Server) handleListBiz(w http.ResponseWriter, _ *http.Request) {
	src, ok := s.mgr.Source().(*SampleSource)
	if !ok {
		writeJSON(w, http.StatusOK, map[string]any{"biz": []any{}})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"biz": src.List()})
}

func (s *Server) handleSample(w http.ResponseWriter, r *http.Request) {
	biz := BizID(r.PathValue("bizId"))
	src, ok := s.mgr.Source().(*SampleSource)
	if !ok {
		writeAPIError(w, http.StatusInternalServerError, errors.New("sample source unavailable"))
		return
	}
	sample, err := src.Sample(biz)
	if err != nil {
		writeAPIError(w, http.StatusNotFound, err)
		return
	}
	writeJSON(w, http.StatusOK, sample)
}

func (s *Server) handleGetPages(w http.ResponseWriter, r *http.Request) {
	req, err := pageRequestFromQuery(r)
	if err != nil {
		writeAPIError(w, http.StatusBadRequest, err)
		return
	}
	visitOpts := VisitOptions{CheckpointID: r.URL.Query().Get("checkpoint")}
	var result *VisitResult
	if truthy(r.URL.Query().Get("revalidate")) {
		result, err = s.mgr.Revalidate(r.Context(), req, visitOpts)
	} else {
		result, err = s.mgr.Visit(r.Context(), req, visitOpts)
	}
	if err != nil {
		writeAPIError(w, statusForError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleRevalidatePage(w http.ResponseWriter, r *http.Request) {
	var req PageRequest
	if err := decodeJSON(r, &req); err != nil {
		writeAPIError(w, http.StatusBadRequest, err)
		return
	}
	result, err := s.mgr.Revalidate(r.Context(), req, VisitOptions{})
	if err != nil {
		writeAPIError(w, statusForError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleAdvanceVersion(w http.ResponseWriter, r *http.Request) {
	var req AdvanceRequest
	if err := decodeJSON(r, &req); err != nil {
		writeAPIError(w, http.StatusBadRequest, err)
		return
	}
	result, err := s.mgr.AdvanceVersion(r.Context(), req)
	if err != nil {
		writeAPIError(w, statusForError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleResetScenario(w http.ResponseWriter, r *http.Request) {
	var body struct {
		BizID   BizID `json:"bizId"`
		Version int64 `json:"version"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, http.StatusBadRequest, err)
		return
	}
	if body.BizID == "" {
		writeAPIError(w, http.StatusBadRequest, ErrMissingBizID)
		return
	}
	result := s.mgr.ResetScenario(body.BizID, body.Version)
	writeJSON(w, http.StatusOK, map[string]any{
		"bizId": string(body.BizID), "version": body.Version,
		"reset": true, "cache": result,
	})
}

func (s *Server) handleInvalidate(w http.ResponseWriter, r *http.Request) {
	var req InvalidateRequest
	if err := decodeJSON(r, &req); err != nil {
		writeAPIError(w, http.StatusBadRequest, err)
		return
	}
	result, err := s.mgr.Invalidate(req)
	if err != nil {
		writeAPIError(w, statusForError(err), err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleClearCache(w http.ResponseWriter, r *http.Request) {
	var body struct {
		BizID BizID `json:"bizId"`
	}
	if r.ContentLength != 0 {
		if err := decodeJSON(r, &body); err != nil {
			writeAPIError(w, http.StatusBadRequest, err)
			return
		}
	}
	result := s.mgr.ClearCache(body.BizID)
	writeJSON(w, http.StatusOK, map[string]any{"cleared": true, "result": result})
}

func (s *Server) handleListCache(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"entries": s.mgr.Cache().List()})
}

func pageRequestFromQuery(r *http.Request) (PageRequest, error) {
	q := r.URL.Query()
	biz := BizID(q.Get("biz"))
	if biz == "" {
		return PageRequest{}, errors.New("missing required query parameter: biz")
	}
	page, err := optionalInt(q.Get("page"), 1)
	if err != nil {
		return PageRequest{}, fmt.Errorf("invalid page: %w", err)
	}
	pageSize, err := optionalInt(q.Get("page_size"), 0)
	if err != nil {
		return PageRequest{}, fmt.Errorf("invalid page_size: %w", err)
	}
	return PageRequest{
		BizID:    biz,
		Filter:   filterFromQuery(q),
		Page:     page,
		PageSize: pageSize,
	}, nil
}

func filterFromQuery(q url.Values) Filter {
	conditions := map[string]string{}
	if raw := q.Get("filter"); raw != "" {
		var decoded map[string]any
		if err := json.Unmarshal([]byte(raw), &decoded); err == nil {
			for key, value := range decoded {
				conditions[key] = fmt.Sprint(value)
			}
		} else {
			for _, pair := range strings.Split(raw, ",") {
				kv := strings.SplitN(pair, "=", 2)
				if len(kv) == 2 {
					conditions[strings.TrimSpace(kv[0])] = strings.TrimSpace(kv[1])
				}
			}
		}
	}
	for key, values := range q {
		if strings.HasPrefix(key, "filter.") && len(values) > 0 {
			conditions[strings.TrimPrefix(key, "filter.")] = values[0]
		}
	}
	if len(conditions) == 0 {
		return Filter{}
	}
	return Filter{Conditions: conditions}
}

func optionalInt(raw string, fallback int) (int, error) {
	if strings.TrimSpace(raw) == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil {
		return 0, err
	}
	return value, nil
}

func truthy(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

func decodeJSON(r *http.Request, dst any) error {
	decoder := json.NewDecoder(r.Body)
	return decoder.Decode(dst)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeAPIError(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]any{"error": err.Error()})
}

func statusForError(err error) int {
	switch {
	case errors.Is(err, ErrBatchNotFound), errors.Is(err, ErrCheckpointNotFound):
		return http.StatusNotFound
	case errors.Is(err, ErrMissingBizID), errors.Is(err, ErrEmptyReceipt), errors.Is(err, ErrReceiptMismatch):
		return http.StatusBadRequest
	case strings.Contains(err.Error(), "unknown business"):
		return http.StatusNotFound
	case strings.Contains(err.Error(), "no data version"):
		return http.StatusBadRequest
	default:
		return http.StatusInternalServerError
	}
}
