package cachepreview

// cleanupTarget 表示一个可执行的最小删除单元：逻辑对象或共享对象副本。
type cleanupTarget struct {
	parentID string
	copyID   string
	id       string
	size     int64
}

// ExecuteCleanup 在单个事务中删除勾选目标。任何删除错误都会恢复执行前
// 的完整缓存索引，并返回 rolled_back 报告；已删除的中间结果不会保留。
func ExecuteCleanup(store *Store, preview Preview) *ExecutionReport {
	snapshot := store.Snapshot()
	targets := resolveCleanupTargets(preview)
	current := make(map[string]IndexRecord)
	for _, record := range store.ActiveRecords() {
		current[record.ID] = record
	}

	removedIDs := make([]string, 0)
	var reclaimedBytes int64
	for _, target := range targets {
		if !targetStillRemovable(target, current) {
			continue
		}

		var err error
		if target.copyID != "" {
			err = store.DeleteCopy(target.parentID, target.copyID)
		} else {
			err = store.Delete(target.id)
		}
		if err != nil {
			store.Restore(snapshot)
			return &ExecutionReport{
				PreviewID:  preview.PreviewID,
				Status:     PreviewRolledBack,
				Reclaimed:  0,
				RemovedIDs: []string{},
				KeptIDs:    append([]string(nil), preview.Selection...),
				Failure: &FailureInfo{
					FailedEntryID: target.id,
					Reason:        err.Error(),
					IndexRestored: true,
				},
				RolledBack: true,
			}
		}

		removedIDs = append(removedIDs, target.id)
		reclaimedBytes += target.size
	}

	return &ExecutionReport{
		PreviewID:  preview.PreviewID,
		Status:     PreviewSucceeded,
		Reclaimed:  reclaimedBytes,
		RemovedIDs: removedIDs,
		RolledBack: false,
	}
}

func resolveCleanupTargets(preview Preview) []cleanupTarget {
	entries := make(map[string]Entry, len(preview.Entries))
	for _, entry := range preview.Entries {
		entries[entry.ID] = entry
	}
	targets := make([]cleanupTarget, 0, len(preview.Selection))
	for _, selectedID := range preview.Selection {
		entry, ok := entries[selectedID]
		if !ok || entry.Status == StatusInUse || entry.Status == StatusSharedKept {
			continue
		}
		if len(entry.Copies) == 0 {
			targets = append(targets, cleanupTarget{
				parentID: entry.ID,
				id:       entry.ID,
				size:     entry.SizeBytes,
			})
			continue
		}
		for _, copy := range entry.Copies {
			if copy.Status == StatusInUse {
				continue
			}
			targets = append(targets, cleanupTarget{
				parentID: entry.ID,
				copyID:   copy.ID,
				id:       copy.ID,
				size:     copy.SizeBytes,
			})
		}
	}
	return targets
}

func targetStillRemovable(target cleanupTarget, current map[string]IndexRecord) bool {
	record, ok := current[target.parentID]
	if !ok {
		return false
	}
	if len(record.UsedBy) > 0 {
		return false
	}
	if target.copyID == "" {
		return true
	}
	for _, copy := range record.Copies {
		if copy.ID == target.copyID {
			return len(copy.UsedBy) == 0
		}
	}
	return false
}
