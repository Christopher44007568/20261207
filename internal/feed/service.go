package feed

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ErrMissingPrerequisite is returned when a request cannot be identified or
// scoped. Callers must surface the error rather than invent values.
var ErrMissingPrerequisite = errors.New("missing feed prerequisite")

// ErrUnknownTarget is returned for a well-formed request with an unsupported
// target. It is deliberately separate from ErrMissingPrerequisite.
var ErrUnknownTarget = errors.New("unknown feed target")

// Item is the stable wire representation of one feed entry.
type Item struct {
	ID        string    `json:"id"`
	Kind      string    `json:"kind"`
	Author    string    `json:"author"`
	Handle    string    `json:"handle"`
	Avatar    string    `json:"avatar"`
	Title     string    `json:"title"`
	Body      string    `json:"body"`
	Meta      string    `json:"meta"`
	Accent    string    `json:"accent"`
	Published time.Time `json:"publishedAt"`
}

// Request describes a feed snapshot request. RequestID and Target are required
// prerequisites and are never synthesized by the service.
type Request struct {
	ID        string
	Target    string
	Cursor    string
	Limit     int
	ArrivedAt time.Time
}

// Result is the ordered response envelope. RequestID travels with the result
// even when many requests share a target.
type Result struct {
	RequestID  string    `json:"requestId"`
	Sequence   int64     `json:"sequence"`
	Target     string    `json:"target"`
	Cursor     string    `json:"cursor,omitempty"`
	NextCursor string    `json:"nextCursor"`
	Items      []Item    `json:"items"`
	ArrivedAt  time.Time `json:"arrivedAt"`
	ReleasedAt time.Time `json:"releasedAt"`
}

type job struct {
	request  Request
	sequence int64
	ctx      context.Context
	resp     chan Result
}

// Service serializes snapshot generation in request-arrival order. The
// dispatcher is intentionally single-threaded: even if a later request would
// finish generating sooner, it cannot overtake an earlier request.
type Service struct {
	mu        sync.Mutex
	nextSeq   int64
	queue     chan job
	done      chan struct{}
	closeOnce sync.Once
	closed    bool
}

// NewService starts the ordered dispatcher.
func NewService() *Service {
	s := &Service{
		queue: make(chan job, 128),
		done:  make(chan struct{}),
	}
	go s.dispatch()
	return s
}

// Close stops accepting work and waits for the dispatcher to finish.
func (s *Service) Close() {
	s.closeOnce.Do(func() {
		s.mu.Lock()
		s.closed = true
		close(s.queue)
		s.mu.Unlock()
		<-s.done
	})
}

// Submit queues a request and resolves with its own response envelope. The
// returned channel is buffered so a canceled caller cannot deadlock dispatch.
func (s *Service) Submit(ctx context.Context, req Request) (<-chan Result, error) {
	if strings.TrimSpace(req.ID) == "" {
		return nil, fmt.Errorf("%w: request id", ErrMissingPrerequisite)
	}
	if strings.TrimSpace(req.Target) == "" {
		return nil, fmt.Errorf("%w: target", ErrMissingPrerequisite)
	}
	if !KnownTarget(req.Target) {
		return nil, fmt.Errorf("%w: %s", ErrUnknownTarget, req.Target)
	}
	if req.Cursor != "" {
		if _, err := strconv.Atoi(req.Cursor); err != nil {
			return nil, fmt.Errorf("%w: cursor", ErrMissingPrerequisite)
		}
	}
	if req.Limit <= 0 || req.Limit > 20 {
		req.Limit = 8
	}

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, errors.New("feed service is closed")
	}
	if req.ArrivedAt.IsZero() {
		req.ArrivedAt = time.Now().UTC()
	}
	s.nextSeq++
	sequence := s.nextSeq
	response := make(chan Result, 1)
	select {
	case s.queue <- job{request: req, sequence: sequence, ctx: ctx, resp: response}:
		s.mu.Unlock()
		return response, nil
	default:
		s.mu.Unlock()
		return nil, errors.New("feed queue is full")
	}
}

func (s *Service) dispatch() {
	defer close(s.done)
	for work := range s.queue {
		result := buildResult(work.request)
		result.Sequence = work.sequence
		// Keep response release strictly in queue order.
		time.Sleep(releaseDelay(work.request))
		work.resp <- result
	}
}

// releaseDelay is deliberately small; it makes ordering observable in tests
// without turning ordinary refreshes into a noticeably slow operation.
func releaseDelay(req Request) time.Duration {
	last := 0
	if req.Cursor != "" {
		last, _ = strconv.Atoi(req.Cursor)
	}
	return time.Duration((last%3)+1) * 2 * time.Millisecond
}

func buildResult(req Request) Result {
	cursor := 0
	if req.Cursor != "" {
		cursor, _ = strconv.Atoi(req.Cursor)
	}
	now := time.Now().UTC()
	templates := targetTemplates[req.Target]
	items := make([]Item, 0, req.Limit)
	for offset := 0; offset < req.Limit; offset++ {
		index := cursor + offset
		tpl := templates[index%len(templates)]
		items = append(items, Item{
			ID:        fmt.Sprintf("%s-%03d-%s", req.Target, index, strings.TrimSpace(req.ID)),
			Kind:      tpl.kind,
			Author:    tpl.author,
			Handle:    tpl.handle,
			Avatar:    tpl.avatar,
			Title:     tpl.title,
			Body:      tpl.body,
			Meta:      fmt.Sprintf("%s · %s", tpl.meta, relativeTime(index)),
			Accent:    tpl.accent,
			Published: now.Add(-time.Duration(index*11) * time.Minute),
		})
	}
	return Result{
		RequestID:  req.ID,
		Target:     req.Target,
		Cursor:     req.Cursor,
		NextCursor: strconv.Itoa(cursor + req.Limit),
		Items:      items,
		ArrivedAt:  req.ArrivedAt,
		ReleasedAt: now,
	}
}

func relativeTime(index int) string {
	if index == 0 {
		return "刚刚"
	}
	if index < 4 {
		return fmt.Sprintf("%d 分钟前", index*2)
	}
	return fmt.Sprintf("%d 小时前", index/2)
}
