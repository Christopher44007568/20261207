package schedule

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ErrSourceNotFound is returned when a removal targets an unknown source.
var ErrSourceNotFound = errors.New("source object not found")

// Proxy is the stateful local request proxy for the multi-density stage.
// It serves the fixed field set and models source removal / fault injection
// for repeatable local tests.
type Proxy struct {
	mu      sync.Mutex
	sources map[string]Source
	order   []string
	now     func() time.Time
}

// NewProxy creates a proxy seeded with the fixed source objects.
func NewProxy() *Proxy {
	p := &Proxy{now: time.Now}
	p.Reset()
	return p
}

// Reset restores the seed source registry.
func (p *Proxy) Reset() {
	p.mu.Lock()
	defer p.mu.Unlock()
	seed := append([]Source{PrimarySource()}, ExtraSources()...)
	p.sources = make(map[string]Source, len(seed))
	p.order = make([]string, 0, len(seed))
	for _, src := range seed {
		p.sources[src.ID] = src
		p.order = append(p.order, src.ID)
	}
}

// Sources returns the registered source objects in seed order.
func (p *Proxy) Sources() []Source {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := make([]Source, 0, len(p.order))
	for _, id := range p.order {
		if src, ok := p.sources[id]; ok {
			out = append(out, src)
		}
	}
	return out
}

// Source reports one source and whether it is still registered.
func (p *Proxy) Source(id string) (Source, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	src, ok := p.sources[id]
	return src, ok
}

// RemoveSource deletes a source object from the registry.
func (p *Proxy) RemoveSource(id string) (Source, []Source, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	removed, ok := p.sources[id]
	if !ok {
		return Source{}, p.sourcesSnapshotLocked(), ErrSourceNotFound
	}
	delete(p.sources, id)
	p.order = removeString(p.order, id)
	return removed, p.sourcesSnapshotLocked(), nil
}

func (p *Proxy) sourcesSnapshotLocked() []Source {
	out := make([]Source, 0, len(p.order))
	for _, id := range p.order {
		if src, ok := p.sources[id]; ok {
			out = append(out, src)
		}
	}
	return out
}

func removeString(items []string, target string) []string {
	out := items[:0]
	for _, item := range items {
		if item != target {
			out = append(out, item)
		}
	}
	return out
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func setStageHeaders(w http.ResponseWriter, requestID string) {
	w.Header().Set("X-Stage-Id", StageID)
	w.Header().Set("X-Version", Version)
	w.Header().Set("X-Data-Source", PrimarySource().URI)
	if requestID != "" {
		w.Header().Set("X-Request-Id", requestID)
	}
}

func parseDelay(r *http.Request) time.Duration {
	raw := r.URL.Query().Get("delay")
	if raw == "" {
		return 0
	}
	ms, err := strconv.Atoi(raw)
	if err != nil || ms < 0 {
		return 0
	}
	if ms > 5000 {
		ms = 5000
	}
	return time.Duration(ms) * time.Millisecond
}

// Handler returns the /api router for the proxy.
func (p *Proxy) Handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		setStageHeaders(w, "health")
		writeJSON(w, http.StatusOK, map[string]string{
			"status": "ok", "service": "schedproxy", "version": Version, "stageId": StageID,
		})
	})

	mux.HandleFunc("GET /api/stages/multi-density", func(w http.ResponseWriter, r *http.Request) {
		src, ok := p.Source(PrimarySource().ID)
		descriptorSource := PrimarySource()
		if ok {
			descriptorSource = src
		} else {
			// The identity remains known even after the source object was
			// removed; the Removed flag tells the stage to archive old data.
			descriptorSource.Removed = true
		}
		desc := Descriptor(descriptorSource)
		for _, omitted := range strings.Split(r.URL.Query().Get("omit"), ",") {
			switch strings.TrimSpace(omitted) {
			case "source":
				desc.Source = Source{}
			case "version":
				desc.Version = ""
			case "failureNode":
				desc.FailureNode = ""
			}
		}
		setStageHeaders(w, "descriptor")
		writeJSON(w, http.StatusOK, desc)
	})

	mux.HandleFunc("GET /api/stages/multi-density/grid", func(w http.ResponseWriter, r *http.Request) {
		if delay := parseDelay(r); delay > 0 {
			select {
			case <-time.After(delay):
			case <-r.Context().Done():
				return
			}
		}
		density := NormalizeDensity(r.URL.Query().Get("density"))
		failNode := strings.TrimSpace(r.URL.Query().Get("fail"))
		if failNode != "" {
			setStageHeaders(w, "fail-"+failNode)
			writeJSON(w, http.StatusInternalServerError, StageErrorForFailure(failNode, PrimarySource().URI))
			return
		}
		if _, ok := p.Source(PrimarySource().ID); !ok {
			setStageHeaders(w, "source-removed")
			writeJSON(w, http.StatusGone, StageError{
				Code: "SOURCE_REMOVED", Message: "来源对象已移除，旧响应已归入多密度环节历史区",
				FailureNode: "resolve-source", AtStep: "resolve-source", Source: PrimarySource().URI,
			})
			return
		}
		query := r.URL.RawQuery
		resp := BuildGridResponse(density, PrimarySource(), query, p.now())
		setStageHeaders(w, resp.RequestID)
		writeJSON(w, http.StatusOK, resp)
	})

	mux.HandleFunc("GET /api/sources", func(w http.ResponseWriter, r *http.Request) {
		setStageHeaders(w, "sources")
		writeJSON(w, http.StatusOK, map[string]any{"sources": p.Sources()})
	})

	removeHandler := func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		removed, remaining, err := p.RemoveSource(id)
		if err != nil {
			writeJSON(w, http.StatusNotFound, StageError{
				Code: "SOURCE_NOT_FOUND", Message: err.Error(), FailureNode: "resolve-source", AtStep: "resolve-source",
			})
			return
		}
		setStageHeaders(w, "remove-"+id)
		writeJSON(w, http.StatusOK, map[string]any{"removed": removed, "sources": remaining})
	}
	mux.HandleFunc("POST /api/sources/{id}/remove", removeHandler)
	mux.HandleFunc("DELETE /api/sources/{id}", removeHandler)

	mux.HandleFunc("POST /api/reset", func(w http.ResponseWriter, r *http.Request) {
		p.Reset()
		setStageHeaders(w, "reset")
		writeJSON(w, http.StatusOK, map[string]any{"reset": true, "sources": p.Sources()})
	})

	return mux
}
