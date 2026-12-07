package offlinepack

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

func (e *Engine) ValidateInstruction(instructionID, reason, buildID string) (ValidationRecord, error) {
	if reason == "" {
		reason = RecordManual
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, ok := e.state.Instructions[instructionID]; !ok {
		return ValidationRecord{}, fmt.Errorf("%w: instruction %s", ErrNotFound, instructionID)
	}
	rec := e.validateInstructionLocked(instructionID, reason, buildID)
	if err := e.saveState(e.state); err != nil {
		return ValidationRecord{}, err
	}
	return *rec, nil
}

func (e *Engine) ValidateQueue() ([]ValidationRecord, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	ids := make([]string, 0, len(e.state.Instructions))
	for id := range e.state.Instructions {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	records := make([]ValidationRecord, 0, len(ids))
	for _, id := range ids {
		rec := e.validateInstructionLocked(id, RecordQueue, "")
		records = append(records, *rec)
	}
	if err := e.saveState(e.state); err != nil {
		return nil, err
	}
	return records, nil
}

func (e *Engine) ValidateMaterialDependents(materialID string) ([]ValidationRecord, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	affected := dependentInstructionsLocked(e.state, materialID)
	records := make([]ValidationRecord, 0, len(affected))
	for _, id := range affected {
		rec := e.validateInstructionLocked(id, RecordMaterialReplace, "")
		rec.MaterialID = materialID
		records = append(records, *rec)
	}
	if err := e.saveState(e.state); err != nil {
		return nil, err
	}
	return records, nil
}

// validateInstructionLocked appends a durable validation record and updates the
// owning queue item. Callers must hold e.mu and are responsible for saving.
func (e *Engine) validateInstructionLocked(instructionID, reason, buildID string) *ValidationRecord {
	now := e.now()
	rec := &ValidationRecord{
		ID:            newID("rec"),
		At:            now,
		Reason:        reason,
		InstructionID: instructionID,
		BuildID:       buildID,
		Checks:        []CheckResult{},
	}
	addCheck := func(code string, ok bool, message string, refKey string) {
		rec.Checks = append(rec.Checks, CheckResult{Code: code, OK: ok, Message: message, RefKey: refKey})
	}

	ins, ok := e.state.Instructions[instructionID]
	if !ok {
		addCheck("instruction_missing", false, "审批说明不存在", "")
		rec.OK = false
		rec.Message = "审批说明不存在"
		e.appendRecordLocked(rec)
		return rec
	}
	if !ins.Confirmed {
		addCheck("instruction_unconfirmed", false, "审批说明尚未确认", "")
	} else {
		addCheck("instruction_confirmed", true, "审批说明已确认", "")
	}
	if bodyPath, err := e.Resolve(ins.BodyPath); err != nil {
		addCheck("instruction_path_invalid", false, err.Error(), "")
	} else if _, _, err := hashFile(bodyPath); err != nil {
		addCheck("instruction_body_read_failed", false, err.Error(), "")
	} else {
		addCheck("instruction_body_readable", true, "审批说明正文可读", "")
	}
	if len(ins.References) == 0 {
		addCheck("reference_missing", false, "审批说明没有引用任何材料版本", "")
	}

	for _, ref := range ins.References {
		key := ref.Key()
		if ref.MaterialID == "" || ref.Version <= 0 {
			addCheck("reference_invalid", false, "引用缺少材料 ID 或版本号", key)
			continue
		}
		material, materialOK := e.state.Materials[ref.MaterialID]
		if !materialOK {
			addCheck("material_missing", false, "引用的材料不存在", key)
			continue
		}
		versions := e.state.Versions[ref.MaterialID]
		var version *MaterialVersion
		for i := range versions {
			if versions[i].Version == ref.Version {
				version = &versions[i]
				break
			}
		}
		if version == nil {
			addCheck("version_missing", false, fmt.Sprintf("材料 %s 的 v%d 不存在", ref.MaterialID, ref.Version), key)
			continue
		}
		if version.State == VersionArchived {
			addCheck("material_archived", false, fmt.Sprintf("引用版本已进入历史区：%s", version.ArchivedPath), key)
			continue
		}
		if version.ExpiresAt != nil && !version.ExpiresAt.After(now) {
			addCheck("material_expired", false, fmt.Sprintf("材料版本已于 %s 过期", version.ExpiresAt.Format(time.RFC3339)), key)
		}
		if !version.Confirmed || !material.Confirmed {
			addCheck("material_unconfirmed", false, "引用的材料版本尚未确认，不能进入完成包", key)
		}
		path, err := e.Resolve(version.Path)
		if err != nil {
			addCheck("material_path_invalid", false, err.Error(), key)
			continue
		}
		sum, size, err := hashFile(path)
		if err != nil {
			addCheck("attachment_read_failed", false, "附件读取失败："+err.Error(), key)
			continue
		}
		if sum != version.SHA256 || size != version.Size {
			addCheck("material_hash_mismatch", false, "文件内容与登记的版本元数据不一致", key)
			continue
		}
		addCheck("reference_version_valid", true, fmt.Sprintf("精确引用 %s 可读且校验一致", key), key)
	}

	rec.OK = true
	var failures []string
	for _, check := range rec.Checks {
		if !check.OK {
			rec.OK = false
			if check.Message != "" {
				failures = append(failures, check.Message)
			}
		}
	}
	rec.Message = strings.Join(failures, "; ")
	e.appendRecordLocked(rec)
	e.syncQueueItemValidationLocked(ins, rec)
	return rec
}

func (e *Engine) appendRecordLocked(rec *ValidationRecord) {
	e.state.Records = append(e.state.Records, *rec)
}

func (e *Engine) syncQueueItemValidationLocked(ins *Instruction, rec *ValidationRecord) {
	item := queueItemByInstructionLocked(&e.state.Queue, ins.ID)
	if item == nil {
		return
	}
	item.UpdatedAt = e.now()
	item.LastValidationID = rec.ID
	if rec.OK {
		item.Status = ItemReady
		item.LastError = ""
		return
	}
	readFailure := false
	blocked := false
	for _, check := range rec.Checks {
		if check.OK {
			continue
		}
		switch check.Code {
		case "attachment_read_failed", "material_hash_mismatch", "instruction_body_read_failed":
			readFailure = true
		case "material_unconfirmed", "material_expired", "material_archived", "version_missing", "material_missing", "reference_invalid", "instruction_unconfirmed":
			blocked = true
		}
	}
	if readFailure {
		item.Status = ItemFailed
	} else if blocked {
		item.Status = ItemBlocked
	} else {
		item.Status = ItemFailed
	}
	item.LastError = rec.Message
}

func (e *Engine) Records() []ValidationRecord {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return append([]ValidationRecord(nil), e.state.Records...)
}

func (e *Engine) History() []HistoryEntry {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return append([]HistoryEntry(nil), e.state.History...)
}
