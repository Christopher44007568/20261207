package queue

import (
	"sort"
	"strings"

	"offlinequeue/internal/domain"
	"offlinequeue/internal/identity"
)

// AddOperationInput is the stable enqueue request. ID is the operation identity.
type AddOperationInput struct {
	ID           string               `json:"id"`
	GroupID      string               `json:"groupId"`
	GroupName    string               `json:"groupName"`
	Name         string               `json:"name"`
	RecordID     string               `json:"recordId"`
	Kind         domain.OperationKind `json:"kind"`
	Fields       map[string]any       `json:"fields,omitempty"`
	BaseVersion  int64                `json:"baseVersion"`
	Dependencies []string             `json:"dependencies,omitempty"`
}

// ControlSelector addresses either explicit operation identities or branches.
type ControlSelector struct {
	OperationIDs []string `json:"operationIds"`
	GroupIDs     []string `json:"groupIds"`
}

// ControlResult describes the identities changed by a control request.
type ControlResult struct {
	Action  string   `json:"action"`
	Changed []string `json:"changed"`
	Groups  []string `json:"groups"`
	Skipped []string `json:"skipped,omitempty"`
}

func (e *Engine) AddOperation(in AddOperationInput) (*domain.Operation, bool, error) {
	in.ID = strings.TrimSpace(in.ID)
	in.GroupID = strings.TrimSpace(in.GroupID)
	in.RecordID = strings.TrimSpace(in.RecordID)
	if in.RecordID == "" {
		return nil, false, ErrInvalidInput("recordId is required")
	}
	if in.Kind != domain.KindCreate && in.Kind != domain.KindUpdate && in.Kind != domain.KindDelete {
		return nil, false, ErrInvalidInput("kind must be create, update or delete")
	}
	for _, dep := range in.Dependencies {
		if dep == "" {
			return nil, false, ErrInvalidInput("dependency ids must not be empty")
		}
	}

	e.mu.Lock()
	defer e.mu.Unlock()

	if in.ID == "" {
		in.ID = identity.New("op")
	}
	if existing := findOperation(e.state, in.ID); existing != nil {
		if existing.Kind == in.Kind && existing.RecordID == in.RecordID {
			return cloneOperation(existing), false, nil
		}
		return nil, false, ErrConflict("operation id " + in.ID + " already exists with different content")
	}
	for _, depID := range in.Dependencies {
		if findOperation(e.state, depID) == nil {
			return nil, false, ErrNotFound("dependency operation " + depID + " does not exist")
		}
		if WouldCreateCycle(e.state, in.ID, depID) {
			return nil, false, ErrInvalidInput("dependency would create a cycle")
		}
	}

	if in.GroupID == "" {
		in.GroupID = identity.New("group")
	}
	group, groupExists := e.state.Groups[in.GroupID]
	if groupExists && group.Status == domain.GroupDiscarded {
		return nil, false, ErrConflict("group " + in.GroupID + " is discarded; use a new branch")
	}
	if !groupExists {
		name := strings.TrimSpace(in.GroupName)
		if name == "" {
			name = "分支 " + shortID(in.GroupID)
		}
		group = &domain.Group{
			ID:        in.GroupID,
			Name:      name,
			Status:    domain.GroupActive,
			CreatedAt: e.Now(),
			UpdatedAt: e.Now(),
		}
		e.state.Groups[in.GroupID] = group
	}

	now := e.Now()
	op := &domain.Operation{
		ID:           in.ID,
		GroupID:      in.GroupID,
		Name:         strings.TrimSpace(in.Name),
		RecordID:     in.RecordID,
		Kind:         in.Kind,
		Fields:       in.Fields,
		BaseVersion:  in.BaseVersion,
		Dependencies: append([]string(nil), in.Dependencies...),
		Sequence:     e.nextSequenceLocked(),
		Status:       domain.StatusQueued,
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	e.state.Operations = append(e.state.Operations, op)
	if _, err := e.saveLocked(); err != nil {
		return nil, false, err
	}
	e.audit("operation.added", "操作已加入离线变更队列", func(ev *domain.AuditEvent) {
		ev.GroupID = op.GroupID
		ev.OperationID = op.ID
		ev.Details = map[string]any{"kind": op.Kind, "recordId": op.RecordID, "sequence": op.Sequence}
	})
	e.Notify()
	return cloneOperation(op), true, nil
}

func (e *Engine) Pause(sel ControlSelector) (*ControlResult, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if err := e.validateSelectorLocked(sel); err != nil {
		return nil, err
	}
	opIDs, groupIDs := e.resolveSelectorLocked(sel)
	result := &ControlResult{Action: "pause", Changed: []string{}, Groups: groupIDs}
	now := e.Now()
	for _, id := range opIDs {
		op := findOperation(e.state, id)
		if op == nil || op.Terminal() {
			result.Skipped = append(result.Skipped, id)
			continue
		}
		if op.Status == domain.StatusRunning {
			op.PauseRequested = true
			result.Changed = append(result.Changed, id+":pause-requested")
			continue
		}
		if op.Status != domain.StatusPaused {
			op.Status = domain.StatusPaused
			op.PauseRequested = false
			op.UpdatedAt = now
			result.Changed = append(result.Changed, id)
		}
	}
	for _, gid := range groupIDs {
		g := e.state.Groups[gid]
		if g == nil || g.Status == domain.GroupDiscarded {
			continue
		}
		g.Status = domain.GroupPaused
		g.UpdatedAt = now
	}
	if _, err := e.saveLocked(); err != nil {
		return nil, err
	}
	e.audit("queue.paused", "已暂停指定操作或分支", func(ev *domain.AuditEvent) {
		ev.Details = map[string]any{"operations": opIDs, "groups": groupIDs}
	})
	return result, nil
}

func (e *Engine) Resume(sel ControlSelector) (*ControlResult, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if err := e.validateSelectorLocked(sel); err != nil {
		return nil, err
	}
	opIDs, groupIDs := e.resolveSelectorLocked(sel)
	result := &ControlResult{Action: "resume", Changed: []string{}, Groups: groupIDs}
	now := e.Now()
	for _, gid := range groupIDs {
		g := e.state.Groups[gid]
		if g == nil {
			continue
		}
		if g.Status == domain.GroupDiscarded {
			return nil, ErrConflict("group " + gid + " has been discarded and cannot resume")
		}
		g.Status = domain.GroupActive
		g.UpdatedAt = now
	}
	for _, id := range opIDs {
		op := findOperation(e.state, id)
		if op == nil {
			continue
		}
		if op.Status == domain.StatusPaused {
			op.Status = domain.StatusQueued
			op.PauseRequested = false
			op.UpdatedAt = now
			result.Changed = append(result.Changed, id)
		} else if op.PauseRequested {
			op.PauseRequested = false
			result.Changed = append(result.Changed, id+":pause-cleared")
		}
	}
	if _, err := e.saveLocked(); err != nil {
		return nil, err
	}
	e.audit("queue.resumed", "已恢复指定操作或分支", func(ev *domain.AuditEvent) {
		ev.Details = map[string]any{"operations": opIDs, "groups": groupIDs}
	})
	e.Notify()
	return result, nil
}

func (e *Engine) Discard(sel ControlSelector) (*ControlResult, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if err := e.validateSelectorLocked(sel); err != nil {
		return nil, err
	}
	opIDs, groupIDs := e.resolveSelectorLocked(sel)
	result := &ControlResult{Action: "discard", Changed: []string{}, Groups: groupIDs}
	now := e.Now()
	for _, id := range opIDs {
		op := findOperation(e.state, id)
		if op == nil {
			continue
		}
		if op.Terminal() {
			result.Skipped = append(result.Skipped, id)
			continue
		}
		if cancel, ok := e.cancel[id]; ok {
			cancel()
			delete(e.cancel, id)
		}
		op.Status = domain.StatusDiscarded
		op.PauseRequested = false
		op.FinishedAt = &now
		op.UpdatedAt = now
		result.Changed = append(result.Changed, id)
	}
	for _, gid := range groupIDs {
		g := e.state.Groups[gid]
		if g != nil {
			g.Status = domain.GroupDiscarded
			g.UpdatedAt = now
		}
	}
	if _, err := e.saveLocked(); err != nil {
		return nil, err
	}
	if _, err := e.reconcileLocked(); err != nil {
		return nil, err
	}
	e.audit("queue.discarded", "已放弃指定操作或分支；其他分支保持不变", func(ev *domain.AuditEvent) {
		ev.Details = map[string]any{"operations": opIDs, "groups": groupIDs}
	})
	return result, nil
}

func (e *Engine) RetryOperation(id string) (*domain.Operation, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	op := findOperation(e.state, id)
	if op == nil {
		return nil, ErrNotFound("operation " + id + " does not exist")
	}
	if op.Status != domain.StatusFailed && op.Status != domain.StatusBlocked {
		return nil, ErrConflict("only failed or blocked operations can be retried")
	}
	op.Status = domain.StatusQueued
	op.UpdatedAt = e.Now()
	if _, err := e.saveLocked(); err != nil {
		return nil, err
	}
	e.audit("operation.retry", "已将失败操作重新放入队列", func(ev *domain.AuditEvent) {
		ev.OperationID = id
		ev.GroupID = op.GroupID
	})
	e.Notify()
	return cloneOperation(op), nil
}

func (e *Engine) validateSelectorLocked(sel ControlSelector) error {
	for _, id := range sel.OperationIDs {
		if findOperation(e.state, id) == nil {
			return ErrNotFound("operation " + id + " does not exist")
		}
	}
	for _, gid := range sel.GroupIDs {
		if e.state.Groups[gid] == nil {
			return ErrNotFound("group " + gid + " does not exist")
		}
	}
	if len(sel.OperationIDs) == 0 && len(sel.GroupIDs) == 0 {
		return ErrInvalidInput("operationIds or groupIds is required")
	}
	return nil
}

func (e *Engine) resolveSelectorLocked(sel ControlSelector) ([]string, []string) {
	opSet := make(map[string]struct{})
	groupSet := make(map[string]struct{})
	for _, id := range sel.OperationIDs {
		opSet[id] = struct{}{}
	}
	for _, gid := range sel.GroupIDs {
		groupSet[gid] = struct{}{}
		for _, op := range e.state.Operations {
			if op.GroupID == gid {
				opSet[op.ID] = struct{}{}
			}
		}
	}
	opIDs := make([]string, 0, len(opSet))
	for id := range opSet {
		opIDs = append(opIDs, id)
	}
	groupIDs := make([]string, 0, len(groupSet))
	for gid := range groupSet {
		groupIDs = append(groupIDs, gid)
	}
	sort.Strings(opIDs)
	sort.Strings(groupIDs)
	return opIDs, groupIDs
}

func shortID(id string) string {
	if len(id) <= 12 {
		return id
	}
	return id[len(id)-8:]
}
