package marker

func RestoreSnapshot(store *Store, snapshot *Snapshot) {
	if store == nil || snapshot == nil {
		return
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	if snapshot.Document != nil {
		store.doc = snapshot.Document.Clone()
	}
	store.revision = snapshot.Revision
	store.marks = make(map[string]*Mark, len(snapshot.Marks))
	for _, mark := range snapshot.Marks {
		clone := cloneMark(mark)
		store.marks[clone.ParagraphID] = &clone
	}
	store.pending = make(map[string]*PendingItem, len(snapshot.Pending))
	for _, item := range snapshot.Pending {
		clone := clonePending(item)
		store.pending[clone.ID] = clone
	}
	store.checkpoints = make(map[string]*Checkpoint, len(snapshot.Checkpoints))
	for _, checkpoint := range snapshot.Checkpoints {
		clone := cloneCheckpoint(checkpoint)
		store.checkpoints[clone.ID] = clone
	}
	store.rollbacks = append([]*RollbackRecord(nil), snapshot.Rollbacks...)
	store.runs = make(map[string]*Run, len(snapshot.Runs))
	store.runOrder = make([]string, 0, len(snapshot.Runs))
	for _, run := range snapshot.Runs {
		clone := cloneRun(run)
		store.runs[clone.ID] = clone
		store.runOrder = append(store.runOrder, clone.ID)
	}
	store.conflicts = make(map[string]*Conflict, len(snapshot.Conflicts))
	for _, conflict := range snapshot.Conflicts {
		clone := *conflict
		store.conflicts[clone.ID] = &clone
	}
	store.appliedKeys = make(map[string]struct{})
}
