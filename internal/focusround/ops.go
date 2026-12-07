package focusround

import (
	"fmt"
	"strings"
	"time"

	"focusoutline/internal/theme"
)

// faultActive decides whether seq raises an exception on this submission.
// fail-once consumes the fault on the first failure so the recovery retry
// succeeds; always keeps failing for recovery-drill tests.
func faultActive(cfg FaultConfig, seq int, consumed bool) bool {
	if cfg.Mode == "off" || seq != cfg.AtSeq || cfg.AtSeq <= 0 {
		return false
	}
	switch cfg.Mode {
	case "always":
		return true
	case "fail-once":
		return !consumed
	default:
		return false
	}
}

func sameColor(a, b string) bool {
	ca, errA := theme.ParseColor(a)
	cb, errB := theme.ParseColor(b)
	if errA != nil || errB != nil {
		return strings.EqualFold(strings.TrimSpace(a), strings.TrimSpace(b))
	}
	return int(ca.R+0.5) == int(cb.R+0.5) && int(ca.G+0.5) == int(cb.G+0.5) && int(ca.B+0.5) == int(cb.B+0.5)
}

// SubmitOp records one delayed focus-cycle operation. A fault produces an
// HTTP-style structured error carrying the reason and error point; the
// ledger row is still appended so the failure is never invisible.
func (m *Manager) SubmitOp(roundID string, req OpRequest) (*Round, *Op, *APIError) {
	m.mu.Lock()
	r, ok := m.rounds[roundID]
	if !ok {
		m.mu.Unlock()
		return nil, nil, &APIError{Code: "ROUND_NOT_FOUND", Message: "焦点轮不存在", Reason: "roundId 未登记或服务已重启（mock 台账仅存内存）", Coordinate: "focus-rounds/" + roundID}
	}
	if req.Seq < 1 || req.Seq > len(r.Planned) {
		m.mu.Unlock()
		return nil, nil, &APIError{Code: "UNKNOWN_SEQ", Message: "操作序号越界", Reason: fmt.Sprintf("本轮计划只有 %d 个目标，收到 seq=%d", len(r.Planned), req.Seq), Coordinate: fmt.Sprintf("rounds/%s/ops#%d", roundID, req.Seq)}
	}
	delay := r.DelayMS
	fault := r.Fault
	consumed := r.FaultConsumed
	attempts := 0
	for _, op := range r.Ops {
		if op.Seq == req.Seq && op.Kind == "focus-cycle" {
			attempts++
		}
	}
	m.mu.Unlock()

	start := time.Now()
	if delay > 0 {
		time.Sleep(time.Duration(delay) * time.Millisecond)
	}
	latency := int(time.Since(start).Milliseconds())
	attempt := req.Attempt
	if attempt <= 0 {
		attempt = attempts + 1
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	r = m.rounds[roundID]
	target := r.Planned[req.Seq-1]
	sourceVersion := strings.TrimSpace(req.SourceVersion)
	if sourceVersion == "" {
		sourceVersion = r.SourceVersion
	}
	at := nowRFC3339()

	if faultActive(fault, req.Seq, consumed) {
		r.FaultConsumed = true
		code := fault.Code
		if code == "" {
			code = "FOCUS_ROUND_FAILED"
		}
		reason := fault.Reason
		if reason == "" {
			reason = fmt.Sprintf("第 %d 轮操作在坐标 %s 处异常", req.Seq, target.Coordinate)
		}
		ep := &ErrorPoint{
			Seq: req.Seq, RoundID: roundID, Section: target.Section, TargetID: target.ID,
			Coordinate: target.Coordinate + "/focus-cycle", Property: "focus-cycle",
			Code: code, Reason: reason, At: at, Attempt: attempt,
		}
		op := Op{
			Seq: req.Seq, RoundID: roundID, Attempt: attempt, Kind: "focus-cycle",
			Target: target, SourceVersion: sourceVersion, Context: r.Context,
			Status: "error", LatencyMS: latency, ErrorPoint: ep, RecordedAt: at,
		}
		r.Ops = append(r.Ops, op)
		m.appendLedgerLocked(op)
		r.ErrorPoint = ep
		r.Status = "failed"
		r.UpdatedAt = at
		apiErr := &APIError{Code: code, Message: "焦点轮操作异常", Reason: reason, Coordinate: ep.Coordinate, ErrorPoint: ep}
		return r, &op, apiErr
	}

	op := Op{
		Seq: req.Seq, RoundID: roundID, Attempt: attempt, Kind: "focus-cycle",
		Target: target, SourceVersion: sourceVersion, Context: r.Context,
		Status: "ok", LatencyMS: latency, Observation: req.Observation, RecordedAt: at,
	}
	r.Ops = append(r.Ops, op)
	m.appendLedgerLocked(op)
	r.Diffs = append(r.Diffs, buildDiffs(r, req.Seq, target, req.Observation)...)
	if r.ErrorPoint != nil && r.ErrorPoint.Seq == req.Seq {
		r.ErrorPoint = nil
	}
	markRoundCompletion(r, at)
	r.UpdatedAt = at
	return r, &op, nil
}

func markRoundCompletion(r *Round, at string) {
	resolved := map[int]bool{}
	hadError := false
	for _, op := range r.Ops {
		switch op.Status {
		case "ok", "skipped":
			resolved[op.Seq] = true
		case "error":
			hadError = true
		}
	}
	if len(resolved) == len(r.Planned) && len(r.Planned) > 0 {
		if hadError || len(r.Recovery) > 0 {
			r.Status = "recovered"
		} else {
			r.Status = "completed"
		}
		if r.ErrorPoint != nil {
			r.ErrorPoint = nil
		}
	}
	_ = at
}

// Recover records a recovery action. Retry hands the failed sequence back to
// the client, which re-focuses the real control and resubmits the op; skip
// resolves that sequence and lets the cycle continue at the next target.
func (m *Manager) Recover(roundID string, req RecoverRequest) (*Round, *APIError) {
	m.mu.Lock()
	r, ok := m.rounds[roundID]
	if !ok {
		m.mu.Unlock()
		return nil, &APIError{Code: "ROUND_NOT_FOUND", Reason: "roundId 未登记", Coordinate: "focus-rounds/" + roundID}
	}
	if r.Status != "failed" || r.ErrorPoint == nil {
		m.mu.Unlock()
		return nil, &APIError{Code: "ROUND_NOT_FAILED", Message: "当前轮次没有待恢复错误", Reason: fmt.Sprintf("轮次状态为 %s，无需恢复", r.Status), Coordinate: "rounds/" + roundID + "/recover"}
	}
	delay := r.DelayMS
	ep := r.ErrorPoint
	m.mu.Unlock()

	if delay > 0 {
		time.Sleep(time.Duration(delay) * time.Millisecond)
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	r = m.rounds[roundID]
	strategy := req.Strategy
	if strategy != "skip" {
		strategy = "retry"
	}
	at := nowRFC3339()
	rec := RecoveryRecord{
		At: at, FromSeq: ep.Seq, Strategy: strategy,
		Attempt: len(r.Recovery) + 1, Note: req.Note,
	}
	if rec.Note == "" {
		if strategy == "skip" {
			rec.Note = fmt.Sprintf("跳过 seq=%d（%s），继续后续目标", ep.Seq, ep.TargetID)
		} else {
			rec.Note = fmt.Sprintf("从错误点 seq=%d（%s）重试", ep.Seq, ep.TargetID)
		}
	}
	r.Recovery = append(r.Recovery, rec)

	if strategy == "skip" && ep.Seq >= 1 && ep.Seq <= len(r.Planned) {
		target := r.Planned[ep.Seq-1]
		skipOp := Op{
			Seq: ep.Seq, RoundID: roundID, Attempt: 1, Kind: "skip",
			Target: target, SourceVersion: r.SourceVersion, Context: r.Context,
			Status: "skipped", ErrorPoint: ep, RecordedAt: at,
		}
		r.Ops = append(r.Ops, skipOp)
		m.appendLedgerLocked(skipOp)
		r.ErrorPoint = nil
		markRoundCompletion(r, at)
	} else {
		r.Status = "running"
	}
	r.UpdatedAt = at
	return r, nil
}

// buildDiffs compares the reported real-ring observation with the expected
// theme token snapshot and turns every discrepancy into a sourced diff with
// an actionable todo coordinate.
func buildDiffs(r *Round, seq int, t Target, obs *Observation) []DiffItem {
	var diffs []DiffItem
	mk := func(kind, severity, message, token, property string) DiffItem {
		coord := fmt.Sprintf("%s/%s/%s", t.Section, t.ID, property)
		return DiffItem{
			ID:       fmt.Sprintf("%s-seq%d-%s", r.ID, seq, kind),
			Seq:      seq,
			Severity: severity,
			Kind:     kind,
			Message:  message,
			Source: SourceRef{
				Type: "theme-version", Version: r.SourceVersion, Mode: string(r.Mode),
				Token: "outlines." + string(r.Mode) + "." + token, RoundID: r.ID,
			},
			Todo: TodoCoord{
				Section: t.Section, TargetID: t.ID, Selector: t.Selector,
				Property: property, Coordinate: coord,
			},
			Status: "open",
		}
	}
	if obs == nil || !obs.Focused {
		diffs = append(diffs, mk("focus-lost", "high",
			fmt.Sprintf("seq=%d 目标 %s 操作后未保持焦点，轮廓无法在真实控件上检查", seq, t.Label), "focus", "focus"))
		return diffs
	}
	if obs.OutlineColor != "" && !sameColor(obs.OutlineColor, r.Outline.Color) {
		diffs = append(diffs, mk("outline-color-mismatch", "medium",
			fmt.Sprintf("轮廓颜色实测 %s 与来源版本 %s 期望 %s 不一致", obs.OutlineColor, r.SourceVersion, r.Outline.Color),
			"color", "outline-color"))
	}
	if obs.OutlineWidth != 0 && obs.OutlineWidth != r.Outline.Width {
		diffs = append(diffs, mk("outline-width-mismatch", "low",
			fmt.Sprintf("轮廓宽度实测 %dpx，期望 %dpx", obs.OutlineWidth, r.Outline.Width), "width", "outline-width"))
	}
	if obs.OutlineStyle != "" && obs.OutlineStyle != r.Outline.Style {
		diffs = append(diffs, mk("outline-style-mismatch", "low",
			fmt.Sprintf("轮廓样式实测 %q，期望 %q", obs.OutlineStyle, r.Outline.Style), "style", "outline-style"))
	}
	if obs.OutlineOffset != 0 || r.Outline.Offset != 0 {
		if obs.OutlineOffset != r.Outline.Offset {
			diffs = append(diffs, mk("outline-offset-mismatch", "low",
				fmt.Sprintf("轮廓偏移实测 %dpx，期望 %dpx", obs.OutlineOffset, r.Outline.Offset), "offset", "outline-offset"))
		}
	}
	if obs.RatioSurface > 0 && obs.RatioSurface < 3 {
		diffs = append(diffs, mk("contrast-below-3", "high",
			fmt.Sprintf("轮廓与表面对比度 %.2f:1，低于非文本控件 3:1 下限", obs.RatioSurface), "color", "outline-color"))
	}
	if obs.OcclusionPct > 8 {
		sev := "medium"
		if obs.OcclusionPct > 25 {
			sev = "high"
		}
		diffs = append(diffs, mk("ring-occluded", sev,
			fmt.Sprintf("焦点环约 %.0f%% 被遮挡或裁剪，需要移开遮挡物或调整 offset", obs.OcclusionPct), "offset", "ring-occlusion"))
	}
	return diffs
}
