// Local service for the exhibit-guide demo. It serves the static web
// component and exposes the "container check" phase API. Every response
// of that phase is stamped with a response version, both as an HTTP
// header and as a JSON field.
package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"sync"
	"time"
)

// containerCheckVersion is the response version of the container-check
// phase. Bump it when the payload shape changes.
const containerCheckVersion = "1"

const (
	statusPending = "pending"
	statusRunning = "running"
	statusDone    = "done"
)

type step struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Status string `json:"status"`
}

type checkPhase struct {
	mu     sync.Mutex
	steps  []step
	cancel context.CancelFunc
}

func newCheckPhase() *checkPhase {
	titles := []string{
		"核对展项基础信息",
		"校验讲解素材清单",
		"比对容器宽度断点",
		"确认打印样式范围",
		"归档讲解步骤记录",
	}
	steps := make([]step, len(titles))
	for i, title := range titles {
		steps[i] = step{
			ID:     "step-" + string(rune('1'+i)),
			Title:  title,
			Status: statusPending,
		}
	}
	return &checkPhase{steps: steps}
}

// snapshot returns a consistent view plus the two lists the UI keeps
// after a cancellation: finished steps and still-pending steps.
func (p *checkPhase) snapshot() (steps []step, done []step, pending []step, running bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	steps = make([]step, len(p.steps))
	copy(steps, p.steps)
	for _, s := range steps {
		switch s.Status {
		case statusDone:
			done = append(done, s)
		default:
			pending = append(pending, s)
		}
		if s.Status == statusRunning {
			running = true
		}
	}
	return steps, done, pending, running
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Container-Check-Version", containerCheckVersion)
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func (p *checkPhase) statePayload() map[string]any {
	steps, done, pending, running := p.snapshot()
	return map[string]any{
		"version": containerCheckVersion,
		"running": running,
		"steps":   steps,
		"done":    done,
		"pending": pending,
	}
}

// run executes only the steps that are still pending. Steps already
// done are kept untouched, so a retry after cancellation resumes the
// unfinished remainder instead of redoing everything.
func (p *checkPhase) run() bool {
	p.mu.Lock()
	if p.cancel != nil {
		p.mu.Unlock()
		return false
	}
	ctx, cancel := context.WithCancel(context.Background())
	p.cancel = cancel
	p.mu.Unlock()

	go func() {
		defer func() {
			p.mu.Lock()
			p.cancel = nil
			for i := range p.steps {
				if p.steps[i].Status == statusRunning {
					p.steps[i].Status = statusPending
				}
			}
			p.mu.Unlock()
		}()
		for {
			p.mu.Lock()
			idx := -1
			for i := range p.steps {
				if p.steps[i].Status == statusPending {
					idx = i
					break
				}
			}
			if idx == -1 {
				p.mu.Unlock()
				return
			}
			p.steps[idx].Status = statusRunning
			p.mu.Unlock()

			select {
			case <-ctx.Done():
				return
			case <-time.After(900 * time.Millisecond):
			}

			p.mu.Lock()
			p.steps[idx].Status = statusDone
			p.mu.Unlock()
		}
	}()
	return true
}

// cancelRun stops the current execution. Finished steps stay done and
// the rest stay pending, preserving the two lists for the user.
func (p *checkPhase) cancelRun() {
	p.mu.Lock()
	cancel := p.cancel
	p.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (p *checkPhase) reset() {
	p.cancelRun()
	p.mu.Lock()
	defer p.mu.Unlock()
	for i := range p.steps {
		p.steps[i].Status = statusPending
	}
}

func main() {
	phase := newCheckPhase()
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/container-check/state", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, phase.statePayload())
	})
	mux.HandleFunc("POST /api/container-check/run", func(w http.ResponseWriter, r *http.Request) {
		started := phase.run()
		payload := phase.statePayload()
		payload["started"] = started
		writeJSON(w, http.StatusOK, payload)
	})
	mux.HandleFunc("POST /api/container-check/cancel", func(w http.ResponseWriter, r *http.Request) {
		phase.cancelRun()
		writeJSON(w, http.StatusOK, phase.statePayload())
	})
	mux.HandleFunc("POST /api/container-check/reset", func(w http.ResponseWriter, r *http.Request) {
		phase.reset()
		writeJSON(w, http.StatusOK, phase.statePayload())
	})

	mux.Handle("/", http.FileServer(http.Dir("web")))

	addr := ":" + os.Getenv("PORT")
	if addr == ":" {
		addr = ":8080"
	}
	log.Printf("exhibit guide demo listening on http://localhost%s", addr)
	log.Fatal(http.ListenAndServe(addr, mux))
}
