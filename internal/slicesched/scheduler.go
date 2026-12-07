package slicesched

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"longlist/internal/catalog"
)

type Coordinate struct {
	Page  string `json:"page"`
	Slice int    `json:"slice"`
	Start int    `json:"start"`
	End   int    `json:"end"`
}

type Entry struct {
	CallOrder   int64      `json:"callOrder"`
	RequestID   string     `json:"requestId"`
	Source      string     `json:"source"`
	Coordinate  Coordinate `json:"coordinate"`
	State       string     `json:"state"`
	Reason      string     `json:"reason,omitempty"`
	RecordCount int        `json:"recordCount"`
	SubmittedAt time.Time  `json:"submittedAt"`
	StartedAt   time.Time  `json:"startedAt,omitempty"`
	CompletedAt time.Time  `json:"completedAt,omitempty"`
}

type Request struct {
	RequestID string
	Source    string
	Page      string
	Start     int
	Limit     int
	Fault     string
}

type Result struct {
	CallOrder int64
	Records   []catalog.Record
}

type Error struct {
	Code       string
	Reason     string
	CallOrder  int64
	Coordinate Coordinate
}

func (e *Error) Error() string {
	return e.Reason
}

type Difference struct {
	Kind           string     `json:"kind"`
	Source         string     `json:"source"`
	Coordinate     Coordinate `json:"coordinate"`
	TodoCoordinate Coordinate `json:"todoCoordinate"`
	Reason         string     `json:"reason"`
	CallOrder      int64      `json:"callOrder"`
}

type Snapshot struct {
	Scheduler          string       `json:"scheduler"`
	NextCallOrder      int64        `json:"nextCallOrder"`
	Calls              []Entry      `json:"calls"`
	Pending            []Entry      `json:"pending"`
	PendingDifferences []Difference `json:"pendingDifferences"`
	Differences        []Difference `json:"differences"`
	CompletedCalls     int          `json:"completedCalls"`
	CanceledCalls      int          `json:"canceledCalls"`
	FailedCalls        int          `json:"failedCalls"`
	TotalRecordRows    int          `json:"totalRecordRows"`
}

type queuedCall struct {
	request Request
	entry   *Entry
	done    chan callResult
}

type callResult struct {
	result Result
	err    error
}

type Scheduler struct {
	catalog *catalog.Catalog

	mu      sync.Mutex
	cond    *sync.Cond
	queue   []*queuedCall
	history []*Entry
	nextSeq int64
	closed  bool
}

func New(cat *catalog.Catalog) *Scheduler {
	s := &Scheduler{
		catalog: cat,
		history: make([]*Entry, 0, 300),
	}
	s.cond = sync.NewCond(&s.mu)
	go s.worker()
	return s
}

func (s *Scheduler) Submit(ctx context.Context, request Request) (Result, error) {
	s.mu.Lock()
	s.nextSeq++
	sequence := s.nextSeq
	coordinate := coordinateFor(request)
	entry := &Entry{
		CallOrder:   sequence,
		RequestID:   request.RequestID,
		Source:      request.Source,
		Coordinate:  coordinate,
		State:       "queued",
		SubmittedAt: time.Now().UTC(),
	}
	s.history = append(s.history, entry)
	if len(s.history) > 300 {
		s.history = s.history[len(s.history)-300:]
	}
	call := &queuedCall{request: request, entry: entry, done: make(chan callResult, 1)}
	s.queue = append(s.queue, call)
	s.cond.Signal()
	s.mu.Unlock()

	select {
	case <-ctx.Done():
		s.mu.Lock()
		if entry.State == "queued" {
			entry.State = "canceled"
			entry.Reason = "调用方在排队时取消: " + contextReason(ctx)
			entry.CompletedAt = time.Now().UTC()
		}
		s.mu.Unlock()
		return Result{CallOrder: sequence}, &Error{
			Code:       "call_canceled",
			Reason:     "调用方取消请求: " + contextReason(ctx),
			CallOrder:  sequence,
			Coordinate: coordinate,
		}
	case output := <-call.done:
		return output.result, output.err
	}
}

func (s *Scheduler) Snapshot() Snapshot {
	s.mu.Lock()
	defer s.mu.Unlock()

	snapshot := Snapshot{
		Scheduler:          "长列表切片调度器",
		NextCallOrder:      s.nextSeq + 1,
		Calls:              make([]Entry, 0, len(s.history)),
		Pending:            make([]Entry, 0),
		PendingDifferences: make([]Difference, 0),
		Differences:        make([]Difference, 0),
		CompletedCalls:     0,
		CanceledCalls:      0,
		FailedCalls:        0,
	}
	for _, entry := range s.history {
		copied := *entry
		snapshot.Calls = append(snapshot.Calls, copied)
		switch entry.State {
		case "completed":
			snapshot.CompletedCalls++
			snapshot.TotalRecordRows += entry.RecordCount
		case "canceled":
			snapshot.CanceledCalls++
			snapshot.Differences = append(snapshot.Differences, differenceFor(entry))
		case "failed":
			snapshot.FailedCalls++
			snapshot.Differences = append(snapshot.Differences, differenceFor(entry))
		case "queued", "running":
			snapshot.Pending = append(snapshot.Pending, copied)
			pendingReason := "等待调度"
			if entry.State == "running" {
				pendingReason = "执行中"
			}
			snapshot.PendingDifferences = append(snapshot.PendingDifferences, Difference{
				Kind:           "pending",
				Source:         entry.Source,
				Coordinate:     entry.Coordinate,
				TodoCoordinate: entry.Coordinate,
				Reason:         pendingReason,
				CallOrder:      entry.CallOrder,
			})
		}
	}
	return snapshot
}

func (s *Scheduler) worker() {
	for {
		s.mu.Lock()
		for len(s.queue) == 0 && !s.closed {
			s.cond.Wait()
		}
		if s.closed {
			s.mu.Unlock()
			return
		}
		call := s.queue[0]
		s.queue = s.queue[1:]
		entry := call.entry
		if entry.State == "canceled" {
			s.mu.Unlock()
			call.done <- callResult{err: &Error{
				Code:       "call_canceled",
				Reason:     entry.Reason,
				CallOrder:  entry.CallOrder,
				Coordinate: entry.Coordinate,
			}}
			continue
		}
		entry.State = "running"
		entry.StartedAt = time.Now().UTC()
		s.mu.Unlock()

		var records []catalog.Record
		var err error
		if call.request.Fault != "" {
			err = errors.New(call.request.Fault)
		} else {
			records, _, err = s.fetchSafely(call.request)
		}

		s.mu.Lock()
		entry.CompletedAt = time.Now().UTC()
		if err != nil {
			entry.State = "failed"
			entry.Reason = err.Error()
			s.mu.Unlock()
			call.done <- callResult{err: &Error{
				Code:       "slice_failed",
				Reason:     err.Error(),
				CallOrder:  entry.CallOrder,
				Coordinate: entry.Coordinate,
			}}
			continue
		}
		entry.State = "completed"
		entry.RecordCount = len(records)
		entry.Coordinate.End = pageOrdinalEnd(entry.Coordinate, len(records))
		s.mu.Unlock()

		call.done <- callResult{result: Result{
			CallOrder: entry.CallOrder,
			Records:   records,
		}}
	}
}

func (s *Scheduler) fetchSafely(request Request) (records []catalog.Record, page catalog.Page, err error) {
	defer func() {
		if recovered := recover(); recovered != nil {
			err = fmt.Errorf("调度器处理异常: %v", recovered)
		}
	}()
	return s.catalog.Fetch(request.Page, request.Start, request.Limit)
}

func coordinateFor(request Request) Coordinate {
	end := request.Start
	if request.Limit > 0 {
		end = request.Start + request.Limit - 1
	}
	slice := -1
	if request.Start >= 0 {
		slice = request.Start / catalog.DefaultSliceSize
	}
	return Coordinate{
		Page:  request.Page,
		Slice: slice,
		Start: request.Start,
		End:   end,
	}
}

func differenceFor(entry *Entry) Difference {
	return Difference{
		Kind:           entry.State,
		Source:         entry.Source,
		Coordinate:     entry.Coordinate,
		TodoCoordinate: entry.Coordinate,
		Reason:         entry.Reason,
		CallOrder:      entry.CallOrder,
	}
}

func pageOrdinalEnd(coordinate Coordinate, count int) int {
	if count <= 0 {
		return coordinate.Start
	}
	return coordinate.Start + count - 1
}

func contextReason(ctx context.Context) string {
	if err := ctx.Err(); err != nil {
		return err.Error()
	}
	return "未知原因"
}
