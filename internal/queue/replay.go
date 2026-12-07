package queue

import (
	"context"
	"errors"
	"log"
	"strings"
	"time"

	"offlinequeue/internal/backend"
	"offlinequeue/internal/domain"
)

// ReplayOptions controls one deterministic replay pass.
type ReplayOptions struct {
	RetryFailed bool   `json:"retryFailed"`
	EntryID     string `json:"entryId,omitempty"`
	StageID     string `json:"stageId,omitempty"`
}

// RunSummary is returned after a replay pass and includes durable completion.
type RunSummary struct {
	Processed    int                 `json:"processed"`
	RunOrder     []string            `json:"runOrder"`
	Succeeded    int                 `json:"succeededThisRun"`
	Failed       int                 `json:"failedThisRun"`
	Remaining    int                 `json:"remaining"`
	Paused       int                 `json:"paused"`
	Discarded    int                 `json:"discarded"`
	Stale        int                 `json:"stale"`
	Blocked      int                 `json:"blocked"`
	AllSucceeded bool                `json:"allSucceeded"`
	Settled      bool                `json:"settled"`
	Persisted    bool                `json:"persisted"`
	Checkpoint   domain.Checkpoint   `json:"checkpoint"`
	Disk         *domain.DiskReceipt `json:"disk,omitempty"`
}

// Run replays ready operations in dependency order. It serializes concurrent
// replay calls and keeps control operations responsive between attempts.
func (e *Engine) Run(ctx context.Context, opts ReplayOptions) (*RunSummary, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	e.runMu.Lock()
	defer e.runMu.Unlock()

	summary := &RunSummary{RunOrder: []string{}}
	processed := make(map[string]bool)

	for {
		if err := ctx.Err(); err != nil {
			return e.buildSummary(summary), err
		}

		e.mu.Lock()
		plan, err := e.reconcileLocked()
		if err != nil {
			e.mu.Unlock()
			return summary, err
		}
		var nextID string
		for _, id := range plan.Order {
			op := findOperation(e.state, id)
			if op == nil || processed[op.ID] || !op.Runnable() {
				continue
			}
			if op.Status == domain.StatusFailed && !opts.RetryFailed {
				continue
			}
			if group := e.state.Groups[op.GroupID]; group != nil &&
				(group.Status == domain.GroupPaused || group.Status == domain.GroupDiscarded) {
				continue
			}
			if e.hasUnmetDependencyLocked(op) {
				continue
			}
			nextID = op.ID
			break
		}
		e.mu.Unlock()

		if nextID == "" {
			break
		}
		processed[nextID] = true

		var last *domain.Operation
		for attempt := 0; attempt <= e.maxTransientRetries; attempt++ {
			last = e.executeOnce(ctx, nextID, opts.EntryID, opts.StageID)
			if last == nil || last.Status != domain.StatusFailed ||
				last.LastError == nil || !last.LastError.Retryable ||
				attempt == e.maxTransientRetries {
				break
			}
			wait := time.Duration(10*(1<<attempt)) * time.Millisecond
			if wait > 100*time.Millisecond {
				wait = 100 * time.Millisecond
			}
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
			case <-timer.C:
			}
		}

		summary.Processed++
		summary.RunOrder = append(summary.RunOrder, nextID)
		if last != nil {
			switch last.Status {
			case domain.StatusSucceeded:
				summary.Succeeded++
			case domain.StatusFailed:
				summary.Failed++
			}
		}
	}
	return e.buildSummary(summary), nil
}

func (e *Engine) hasUnmetDependencyLocked(op *domain.Operation) bool {
	for _, depID := range op.Dependencies {
		dep := findOperation(e.state, depID)
		if dep == nil || dep.Status != domain.StatusSucceeded {
			return true
		}
	}
	for _, prior := range e.state.Operations {
		if prior.GroupID == op.GroupID && prior.RecordID == op.RecordID &&
			prior.Sequence < op.Sequence && prior.ID != op.ID &&
			prior.Status != domain.StatusSucceeded {
			return true
		}
	}
	return false
}

func (e *Engine) executeOnce(parent context.Context, opID, entryID, stageID string) *domain.Operation {
	e.mu.Lock()
	op := findOperation(e.state, opID)
	if op == nil {
		e.mu.Unlock()
		return nil
	}
	if !op.Runnable() {
		cp := cloneOperation(op)
		e.mu.Unlock()
		return cp
	}
	now := e.Now()
	op.Status = domain.StatusRunning
	op.Attempts++
	op.StartedAt = &now
	op.UpdatedAt = now

	opCtx, cancelOperation := context.WithCancel(parent)
	e.cancel[opID] = cancelOperation

	req := backend.Request{
		OperationID: op.ID,
		GroupID:     op.GroupID,
		RecordID:    op.RecordID,
		Kind:        op.Kind,
		BaseVersion: op.BaseVersion,
		Fields:      op.Fields,
		Attempt:     op.Attempts,
		EntryID:     entryID,
		StageID:     stageID,
	}
	if _, err := e.saveLocked(); err != nil {
		log.Printf("offlinequeue: persist running %s failed: %v", opID, err)
	}
	e.mu.Unlock()

	callCtx := opCtx
	var cancelCall context.CancelFunc
	if e.callTimeout > 0 {
		callCtx, cancelCall = context.WithTimeout(opCtx, e.callTimeout)
	}
	if cancelCall != nil {
		defer cancelCall()
	}
	receipt, err := e.backend.Apply(callCtx, req)
	return e.commitAttempt(opID, receipt, err)
}

func (e *Engine) commitAttempt(opID string, receipt *domain.Receipt, callErr error) *domain.Operation {
	e.mu.Lock()
	defer e.mu.Unlock()
	op := findOperation(e.state, opID)
	if op == nil {
		return nil
	}
	delete(e.cancel, opID)
	now := e.Now()

	if op.Status == domain.StatusDiscarded {
		if receipt != nil {
			op.Receipt = receipt
			e.audit("operation.result_after_discard", "放弃操作后到达的后端结果仅记入审计", func(ev *domain.AuditEvent) {
				ev.GroupID = op.GroupID
				ev.OperationID = op.ID
				ev.Details = map[string]any{"receiptVersion": receipt.Version, "duplicate": receipt.Duplicate}
			})
		}
		op.FinishedAt = &now
		op.UpdatedAt = now
		_, _ = e.saveLocked()
		return cloneOperation(op)
	}

	if callErr != nil {
		failure := toFailure(callErr, op.Attempts, now)
		op.LastError = failure
		op.FinishedAt = &now
		if op.PauseRequested {
			op.Status = domain.StatusPaused
		} else {
			op.Status = domain.StatusFailed
		}
		op.UpdatedAt = now
		if _, err := e.saveLocked(); err != nil {
			log.Printf("offlinequeue: persist failure %s failed: %v", opID, err)
		}
		e.audit("operation.failed", "操作重放失败，原因已持久化", func(ev *domain.AuditEvent) {
			ev.GroupID = op.GroupID
			ev.OperationID = op.ID
			ev.Details = map[string]any{
				"code": failure.Code, "retryable": failure.Retryable,
				"attempt": failure.Attempt, "currentVersion": failure.CurrentVersion,
			}
		})
		return cloneOperation(op)
	}

	op.Status = domain.StatusSucceeded
	op.Receipt = receipt
	op.LastError = nil
	op.FinishedAt = &now
	op.PauseRequested = false
	op.UpdatedAt = now
	e.updateCheckpointLocked(op, receipt, now)
	if _, err := e.saveLocked(); err != nil {
		log.Printf("offlinequeue: persist success %s failed: %v", opID, err)
	}
	e.audit("operation.succeeded", "操作已按身份确认并落盘", func(ev *domain.AuditEvent) {
		ev.GroupID = op.GroupID
		ev.OperationID = op.ID
		ev.Details = map[string]any{
			"version": receipt.Version, "duplicate": receipt.Duplicate,
			"auditId": receipt.AuditID, "sequence": op.Sequence,
		}
	})
	return cloneOperation(op)
}

func (e *Engine) updateCheckpointLocked(op *domain.Operation, receipt *domain.Receipt, now time.Time) {
	if e.state.Checkpoint.Cursors == nil {
		e.state.Checkpoint.Cursors = make(map[string]domain.Cursor)
	}
	cursor := domain.Cursor{OperationID: op.ID, Sequence: op.Sequence, ConfirmedAt: now}
	if receipt != nil {
		cursor.Version = receipt.Version
	}
	e.state.Checkpoint.Cursors[op.GroupID] = cursor
	e.state.Checkpoint.LastOperationID = op.ID
	e.state.Checkpoint.LastGroupID = op.GroupID
	e.state.Checkpoint.LastSequence = op.Sequence
	e.state.Checkpoint.ConfirmedAt = now
}

func (e *Engine) reconcileLocked() (*Plan, error) {
	plan, err := BuildPlan(e.state)
	if err != nil {
		return nil, err
	}
	now := e.Now()
	changed := false
	for id, reason := range plan.Stale {
		op := findOperation(e.state, id)
		if op == nil || !op.Runnable() {
			continue
		}
		op.Status = domain.StatusStale
		op.LastError = &domain.Failure{
			Code: "stale_after_delete", Message: reason, Retryable: false, At: now,
		}
		op.FinishedAt = &now
		op.UpdatedAt = now
		changed = true
		e.audit("operation.stale", reason, func(ev *domain.AuditEvent) {
			ev.GroupID = op.GroupID
			ev.OperationID = op.ID
		})
	}
	for id, reason := range plan.Blocked {
		op := findOperation(e.state, id)
		if op == nil || !op.Runnable() {
			continue
		}
		op.Status = domain.StatusBlocked
		op.LastError = &domain.Failure{
			Code: "dependency_blocked", Message: reason, Retryable: false, At: now,
		}
		op.FinishedAt = &now
		op.UpdatedAt = now
		changed = true
		e.audit("operation.blocked", reason, func(ev *domain.AuditEvent) {
			ev.GroupID = op.GroupID
			ev.OperationID = op.ID
		})
	}
	if changed {
		if _, err := e.saveLocked(); err != nil {
			return plan, err
		}
	}
	return plan, nil
}

func (e *Engine) buildSummary(base *RunSummary) *RunSummary {
	if base == nil {
		base = &RunSummary{RunOrder: []string{}}
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	st := e.state
	base.Checkpoint = st.Checkpoint
	base.Disk = st.Disk
	for _, op := range st.Operations {
		switch op.Status {
		case domain.StatusQueued, domain.StatusRunning, domain.StatusFailed, domain.StatusBlocked:
			base.Remaining++
		case domain.StatusPaused:
			base.Paused++
		case domain.StatusDiscarded:
			base.Discarded++
		case domain.StatusStale:
			base.Stale++
		}
	}
	if len(st.Operations) > 0 {
		base.AllSucceeded = true
		for _, op := range st.Operations {
			if op.Status != domain.StatusSucceeded {
				base.AllSucceeded = false
				break
			}
		}
	}
	base.Settled = base.Remaining == 0
	base.Persisted = st.Disk != nil && st.Disk.Synced
	return base
}

// RebaseOperation refreshes BaseVersion from the mock/server and returns a
// failed version-conflict operation to the queue.
func (e *Engine) RebaseOperation(ctx context.Context, id string, baseVersion *int64) (*domain.Operation, error) {
	e.mu.Lock()
	op := findOperation(e.state, id)
	if op == nil {
		e.mu.Unlock()
		return nil, ErrNotFound("operation " + id + " does not exist")
	}
	if op.Kind == domain.KindCreate {
		e.mu.Unlock()
		return nil, ErrInvalidInput("create operations do not use a base version")
	}
	recordID := op.RecordID
	e.mu.Unlock()

	snapshot, err := e.backend.GetRecord(ctx, recordID)
	if err != nil {
		return nil, err
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	op = findOperation(e.state, id)
	if op == nil {
		return nil, ErrNotFound("operation " + id + " does not exist")
	}
	now := e.Now()
	if snapshot.Deleted {
		op.Status = domain.StatusStale
		op.LastError = &domain.Failure{
			Code: "record_deleted", Message: "current record is deleted; edit is stale", Retryable: false, At: now,
		}
		op.FinishedAt = &now
	} else {
		op.BaseVersion = snapshot.Version
		if baseVersion != nil {
			op.BaseVersion = *baseVersion
		}
		if op.Status == domain.StatusFailed || op.Status == domain.StatusBlocked {
			op.Status = domain.StatusQueued
		}
	}
	op.UpdatedAt = now
	if _, err := e.saveLocked(); err != nil {
		return nil, err
	}
	e.audit("operation.rebased", "已按服务端当前版本重新绑定基础版本", func(ev *domain.AuditEvent) {
		ev.OperationID = id
		ev.GroupID = op.GroupID
		ev.Details = map[string]any{"baseVersion": op.BaseVersion, "currentVersion": snapshot.Version}
	})
	return cloneOperation(op), nil
}

func toFailure(err error, attempt int, now time.Time) *domain.Failure {
	var apiErr *backend.APIError
	if errors.As(err, &apiErr) {
		return &domain.Failure{
			Code: apiErr.Code, Message: apiErr.Message, HTTPStatus: apiErr.HTTPStatus,
			Attempt: attempt, Retryable: apiErr.Retryable, Timeout: apiErr.Timeout,
			CurrentVersion: apiErr.CurrentVersion, RecordID: apiErr.RecordID, At: now,
		}
	}
	code := "replay_failed"
	timeout := false
	retryable := true
	if errors.Is(err, context.DeadlineExceeded) || strings.Contains(err.Error(), "deadline exceeded") {
		code = "client_timeout"
		timeout = true
	} else if errors.Is(err, context.Canceled) {
		code = "context_canceled"
		retryable = false
	}
	return &domain.Failure{Code: code, Message: err.Error(), Attempt: attempt, Retryable: retryable, Timeout: timeout, At: now}
}
