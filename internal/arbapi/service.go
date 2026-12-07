package arbapi

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
)

// Service is the in-memory local database operation service. It is safe for
// concurrent use. State is intentionally small and seeded so the panel has
// deterministic targets and fault scenarios on first boot.
type Service struct {
	mu sync.Mutex

	now func() time.Time

	targets map[string]*Record
	faults  map[string]FaultConfig

	// ops keyed by op id (defaults to request id).
	ops map[string]*Op
	// faultAttempts counts execute calls per request id so FailFirstN can
	// inject failures across idempotent retries.
	faultAttempts map[string]int

	identities map[string]*Identity
}

// NewService creates a seeded service.
func NewService() *Service {
	seedTime := time.Date(2026, 12, 6, 23, 58, 31, 0, time.UTC)
	s := &Service{
		now:           time.Now,
		targets:       map[string]*Record{},
		faults:        map[string]FaultConfig{},
		ops:           map[string]*Op{},
		faultAttempts: map[string]int{},
		identities:    map[string]*Identity{},
	}
	seed := []Record{
		{Target: "notes/daily", Content: "每日笔记\n- 仲裁面板：优先级队列 + 锁版本\n- 高优先级保存走快车道，草稿走公平队列", LockVersion: 1, UpdatedAt: seedTime, LastWriteAt: seedTime, WriterTab: "seed"},
		{Target: "notes/meeting", Content: "会议纪要\n议题：多标签页写入仲裁、冲突双方保留、合并后提交。", LockVersion: 1, UpdatedAt: seedTime.Add(9 * time.Second), LastWriteAt: seedTime.Add(9 * time.Second), WriterTab: "seed"},
		{Target: "project/plan", Content: "项目计划\n1. IndexedDB 存储与仲裁引擎\n2. Go 版本化读写服务\n3. 冲突合并与重试幂等", LockVersion: 1, UpdatedAt: seedTime.Add(21 * time.Second), LastWriteAt: seedTime.Add(21 * time.Second), WriterTab: "seed"},
		{Target: "draft/inbox", Content: "草稿箱：随时记录的低优先级想法，不会阻塞高优先级保存。", LockVersion: 1, UpdatedAt: seedTime.Add(37 * time.Second), LastWriteAt: seedTime.Add(37 * time.Second), WriterTab: "seed"},
	}
	for i := range seed {
		r := seed[i]
		s.targets[r.Target] = &r
	}
	// The meeting target fails its first two attempts (the panel retries with
	// the same request id and then succeeds), showcasing failed retries.
	s.faults["notes/meeting"] = FaultConfig{Mode: FaultRetryable, FailFirstN: 2}
	s.faults["*"] = FaultConfig{Mode: FaultNone}
	return s
}

// sleepCtx waits for d or ctx cancellation. Returns false when cancelled.
func sleepCtx(ctx context.Context, d time.Duration) bool {
	if d <= 0 {
		return ctx.Err() == nil
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}

func (s *Service) faultConfigFor(target string) FaultConfig {
	if cfg, ok := s.faults[target]; ok && cfg.Mode != "" {
		return cfg
	}
	if cfg, ok := s.faults["*"]; ok {
		return cfg
	}
	return FaultConfig{Mode: FaultNone}
}

// Execute runs one versioned read/write operation. Each call owns a cancel
// context registered under its op id; Cancel can abort it independently.
func (s *Service) Execute(httpCtx context.Context, req OpRequest) Envelope {
	if strings.TrimSpace(req.RequestID) == "" {
		return errorEnvelope(nil, CodeBadRequest, "requestId is required", false, 0)
	}
	if strings.TrimSpace(req.Target) == "" {
		return errorEnvelope(&req, CodeBadRequest, "target is required", false, 0)
	}
	if req.Kind != KindRead && req.Kind != KindWrite {
		return errorEnvelope(&req, CodeBadRequest, `kind must be "read" or "write"`, false, 0)
	}
	if req.Priority == "" {
		req.Priority = "normal"
	}
	opID := strings.TrimSpace(req.OpID)
	if opID == "" {
		opID = req.RequestID
	}
	req.OpID = opID

	s.mu.Lock()
	if existing, ok := s.ops[opID]; ok {
		switch existing.Status {
		case OpSucceeded:
			s.mu.Unlock()
			return s.succeededEnvelope(existing)
		case OpCanceled:
			s.mu.Unlock()
			return canceledEnvelope(existing)
		case OpRunning:
			s.mu.Unlock()
			e := nowEnvelope(KindAccepted, &req, true)
			e.Payload = mustJSON(existing)
			return e
		}
		// A previously failed (retryable) op is re-driven with the same id.
		now := s.now().UTC()
		existing.Status = OpRunning
		existing.Attempt++
		existing.Error = nil
		existing.FinishedAt = nil
		existing.UpdatedAt = now
		existing.StartedAt = &now
		op := existing
		s.mu.Unlock()
		return s.runPipeline(httpCtx, op, req)
	}

	opCtx, cancel := context.WithCancel(context.Background())
	now := s.now().UTC()
	op := &Op{
		ID:             opID,
		RequestID:      req.RequestID,
		RequestVersion: req.RequestVersion,
		Target:         req.Target,
		Kind:           req.Kind,
		Priority:       req.Priority,
		TabID:          req.TabID,
		Status:         OpRunning,
		Attempt:        1,
		CreatedAt:      now,
		UpdatedAt:      now,
		StartedAt:      &now,
		ctx:            opCtx,
		cancel:         cancel,
	}
	s.ops[opID] = op
	s.mu.Unlock()

	// The op context is owned by this operation and cancelled ONLY through
	// Cancel (the per-request cancel endpoint). We deliberately do not tie it
	// to the HTTP request context: retries re-drive the same op id from a new
	// HTTP call, and a finished request's context must never cancel the shared
	// operation. The panel cancels explicitly on user cancel / page close.
	return s.runPipeline(httpCtx, op, req)
}

func (s *Service) runPipeline(httpCtx context.Context, op *Op, req OpRequest) Envelope {
	s.mu.Lock()
	s.faultAttempts[req.RequestID]++
	attemptNo := s.faultAttempts[req.RequestID]
	cfg := s.faultConfigFor(req.Target)
	s.mu.Unlock()

	delay := time.Duration(req.DelayMS) * time.Millisecond
	if cfg.Mode == FaultSlow && cfg.SlowMS > 0 {
		if slow := time.Duration(cfg.SlowMS) * time.Millisecond; slow > delay {
			delay = slow
		}
	}
	if delay > 0 && !sleepCtx(op.ctx, delay) {
		return s.finishCanceled(op, req)
	}
	// Also respect the HTTP request context for non-delayed paths.
	if httpCtx.Err() != nil || op.ctx.Err() != nil {
		return s.finishCanceled(op, req)
	}

	if cfg.Mode == FaultRetryable && attemptNo <= cfg.FailFirstN {
		msg := fmt.Sprintf("注入可重试写入失败：requestId=%s 第 %d 次调用（前 %d 次失败）", req.RequestID, attemptNo, cfg.FailFirstN)
		return s.finishFailed(op, req, &ErrorBody{Code: CodeWriteFailed, Message: msg, Retryable: true})
	}
	if cfg.Mode == FaultAlwaysFail {
		return s.finishFailed(op, req, &ErrorBody{Code: CodeWriteFatal, Message: "注入永久写入失败（fault mode=always_fail）", Retryable: false})
	}

	s.mu.Lock()
	rec := s.targets[req.Target]
	if rec == nil {
		s.mu.Unlock()
		return s.finishFailed(op, req, &ErrorBody{Code: CodeNotFound, Message: "unknown target: " + req.Target, Retryable: false})
	}
	if req.Kind == KindWrite && req.BaseVersion != 0 && req.BaseVersion != rec.LockVersion {
		current := *rec
		s.mu.Unlock()
		return s.finishFailed(op, req, &ErrorBody{
			Code:           CodeVersionConflict,
			Message:        fmt.Sprintf("锁版本冲突：请求基于 v%d，当前为 v%d", req.BaseVersion, rec.LockVersion),
			Retryable:      false,
			CurrentVersion: rec.LockVersion,
		}, &current)
	}

	var result Record
	if req.Kind == KindWrite {
		rec.LockVersion++
		rec.Content = req.Content
		now := s.now().UTC()
		rec.UpdatedAt = now
		rec.LastWriteAt = now
		rec.WriterTab = req.TabID
		result = *rec
	} else {
		result = *rec
	}
	now := s.now().UTC()
	op.Status = OpSucceeded
	op.UpdatedAt = now
	op.FinishedAt = &now
	op.Result = &result
	op.Error = nil
	payload := mustJSON(struct {
		Record  Record `json:"record"`
		Attempt int    `json:"attempt"`
	}{Record: result, Attempt: op.Attempt})
	s.mu.Unlock()

	kind := KindReadResult
	if req.Kind == KindWrite {
		kind = KindWriteResult
	}
	e := nowEnvelope(kind, &req, true)
	e.ServedVersion = result.LockVersion
	e.Payload = payload
	return e
}

func (s *Service) finishFailed(op *Op, req OpRequest, errBody *ErrorBody, current ...*Record) Envelope {
	now := s.now().UTC()
	s.mu.Lock()
	if op.Status == OpRunning {
		op.Status = OpFailed
	}
	op.UpdatedAt = now
	op.FinishedAt = &now
	op.Error = errBody
	var payload any = op
	if len(current) > 0 && current[0] != nil {
		payload = struct {
			Op      *Op    `json:"op"`
			Current Record `json:"current"`
		}{Op: op, Current: *current[0]}
	}
	s.mu.Unlock()

	e := nowEnvelope(KindError, &req, false)
	e.Error = errBody
	e.Payload = mustJSON(payload)
	return e
}

func (s *Service) finishCanceled(op *Op, req OpRequest) Envelope {
	now := s.now().UTC()
	s.mu.Lock()
	if op.Status == OpRunning {
		op.Status = OpCanceled
	}
	op.UpdatedAt = now
	op.FinishedAt = &now
	op.Error = &ErrorBody{Code: CodeCanceled, Message: "操作已被独立取消", Retryable: false}
	payload := mustJSON(op)
	s.mu.Unlock()

	e := nowEnvelope(KindCanceled, &req, false)
	e.Error = op.Error
	e.Payload = payload
	return e
}

func (s *Service) succeededEnvelope(op *Op) Envelope {
	e := nowEnvelope(KindWriteResult, &OpRequest{OpID: op.ID, RequestID: op.RequestID, RequestVersion: op.RequestVersion, Target: op.Target, Kind: op.Kind}, true)
	if op.Kind == "read" {
		e.Kind = KindReadResult
	}
	if op.Result != nil {
		e.ServedVersion = op.Result.LockVersion
		e.Payload = mustJSON(struct {
			Record  Record `json:"record"`
			Attempt int    `json:"attempt"`
			Replay  bool   `json:"replay"`
		}{Record: *op.Result, Attempt: op.Attempt, Replay: true})
	}
	return e
}

func canceledEnvelope(op *Op) Envelope {
	req := OpRequest{OpID: op.ID, RequestID: op.RequestID, RequestVersion: op.RequestVersion, Target: op.Target, Kind: op.Kind}
	e := nowEnvelope(KindCanceled, &req, false)
	e.Error = &ErrorBody{Code: CodeCanceled, Message: "操作已被独立取消", Retryable: false}
	e.Payload = mustJSON(op)
	return e
}

func errorEnvelope(req *OpRequest, code, message string, retryable bool, currentVersion int64) Envelope {
	e := nowEnvelope(KindError, req, false)
	e.Error = &ErrorBody{Code: code, Message: message, Retryable: retryable, CurrentVersion: currentVersion}
	return e
}

// Cancel aborts the op with the given id. It is safe to call repeatedly and
// never touches other operations.
func (s *Service) Cancel(opID string) (*Op, bool) {
	s.mu.Lock()
	op, ok := s.ops[opID]
	var cancel context.CancelFunc
	if ok {
		cancel = op.cancel
	}
	status := OpStatus("")
	if ok {
		status = op.Status
	}
	s.mu.Unlock()
	if ok && status == OpRunning && cancel != nil {
		cancel()
	}
	op, ok = s.GetOp(opID)
	return op, ok
}

// GetOp returns a snapshot of one operation.
func (s *Service) GetOp(id string) (*Op, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	op, ok := s.ops[id]
	if !ok {
		return nil, false
	}
	cp := *op
	return &cp, true
}

// ListOps returns recent operations, newest first.
func (s *Service) ListOps(limit int) []*Op {
	s.mu.Lock()
	defer s.mu.Unlock()
	ops := make([]*Op, 0, len(s.ops))
	for _, op := range s.ops {
		cp := *op
		ops = append(ops, &cp)
	}
	sort.Slice(ops, func(i, j int) bool { return ops[i].CreatedAt.After(ops[j].CreatedAt) })
	if limit > 0 && len(ops) > limit {
		ops = ops[:limit]
	}
	return ops
}

// Targets returns all target views sorted by name.
func (s *Service) Targets() []TargetView {
	s.mu.Lock()
	defer s.mu.Unlock()
	names := make([]string, 0, len(s.targets))
	for name := range s.targets {
		names = append(names, name)
	}
	sort.Strings(names)
	views := make([]TargetView, 0, len(names))
	for _, name := range names {
		rec := *s.targets[name]
		fault := s.faults[name]
		if fault.Mode == "" {
			fault = s.faults["*"]
		}
		if fault.Mode == "" {
			fault = FaultConfig{Mode: FaultNone}
		}
		views = append(views, TargetView{Record: rec, Fault: fault})
	}
	return views
}

// FaultMap returns the current fault configuration map.
func (s *Service) FaultMap() map[string]FaultConfig {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]FaultConfig, len(s.faults))
	for k, v := range s.faults {
		out[k] = v
	}
	return out
}

// SetFaults applies a fault update and returns the full map.
func (s *Service) SetFaults(u FaultUpdate) map[string]FaultConfig {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(u.Configs) > 0 {
		for target, cfg := range u.Configs {
			s.validateFault(cfg)
			s.faults[target] = cfg
		}
	}
	if u.Target != "" && u.Config != nil {
		s.validateFault(*u.Config)
		s.faults[u.Target] = *u.Config
	}
	out := make(map[string]FaultConfig, len(s.faults))
	for k, v := range s.faults {
		out[k] = v
	}
	return out
}

func (s *Service) validateFault(cfg FaultConfig) {
	switch cfg.Mode {
	case FaultNone, FaultRetryable, FaultAlwaysFail, FaultSlow:
	default:
		cfg.Mode = FaultNone
	}
}

// HeartbeatIdentity upserts a tab queue identity.
func (s *Service) HeartbeatIdentity(h IdentityHeartbeat) *Identity {
	now := s.now().UTC()
	s.mu.Lock()
	defer s.mu.Unlock()
	id, ok := s.identities[h.TabID]
	if !ok {
		id = &Identity{TabID: h.TabID, StartedAt: now}
		s.identities[h.TabID] = id
	}
	id.LastSeenAt = now
	id.State = "active"
	if len(h.Targets) > 0 {
		id.Targets = h.Targets
	}
	cp := *id
	return &cp
}

// ReleaseIdentity marks a tab identity released (page close / explicit leave).
func (s *Service) ReleaseIdentity(tabID string) *Identity {
	now := s.now().UTC()
	s.mu.Lock()
	defer s.mu.Unlock()
	id, ok := s.identities[tabID]
	if !ok {
		id = &Identity{TabID: tabID, StartedAt: now}
		s.identities[tabID] = id
	}
	id.State = "released"
	id.LastSeenAt = now
	cp := *id
	return &cp
}

// Identities returns identity snapshots with stale ones computed from age.
func (s *Service) Identities(staleAfter time.Duration) []*Identity {
	now := s.now().UTC()
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*Identity, 0, len(s.identities))
	for _, id := range s.identities {
		cp := *id
		if cp.State == "active" && now.Sub(cp.LastSeenAt) > staleAfter {
			cp.State = "stale"
		}
		out = append(out, &cp)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].LastSeenAt.After(out[j].LastSeenAt) })
	return out
}
