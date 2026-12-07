package manager

import "slotfallback/internal/simulator"

// Process validates and applies one entry, returning its final status.
func (m *Manager) Process(e simulator.Entry) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.revision++

	// Replay / late results never overwrite a final confirmation.
	if e.Kind == simulator.KindReplay || e.Kind == simulator.KindLate {
		return m.processReplay(e)
	}

	// Empty content is skipped, but the reason and source remain visible.
	if e.Content == "" {
		m.recordSkipped(e, ReasonEmptyContent)
		return StatusSkipped
	}

	// A missing named slot does not block the rest of the render.
	if !m.declared[e.SlotName] {
		m.recordSkipped(e, ReasonMissingSlot)
		return StatusSkipped
	}

	if e.Kind == simulator.KindRemove {
		delete(m.active, e.SlotName)
		m.appendHistory(e, StatusRemoved, "")
		return StatusRemoved
	}

	// A second confirmed name goes to the repair queue.
	if _, taken := m.active[e.SlotName]; taken {
		m.repair = append(m.repair, RepairItem{
			EntryID:  e.EntryID,
			SlotName: e.SlotName,
			Reason:   ReasonDuplicateName,
			Source:   e.Source,
			At:       e.At,
			Content:  e.Content,
		})
		m.appendHistory(e, StatusToRepair, ReasonDuplicateName)
		return StatusToRepair
	}

	m.active[e.SlotName] = Decision{
		SlotName: e.SlotName,
		EntryID:  e.EntryID,
		Kind:     e.Kind,
		Content:  e.Content,
		Layer:    e.Layer,
		Version:  e.Version,
		At:       e.At,
	}
	m.appendHistory(e, StatusApplied, "")
	return StatusApplied
}

// ProcessAll applies a batch in order.
func (m *Manager) ProcessAll(entries []simulator.Entry) []string {
	statuses := make([]string, len(entries))
	for i, e := range entries {
		statuses[i] = m.Process(e)
	}
	return statuses
}

func (m *Manager) processReplay(e simulator.Entry) string {
	originalID := e.ReplayOf
	if originalID == "" {
		originalID = e.EntryID
	}
	_, knownOriginal := m.seenIDs[originalID]
	if !knownOriginal {
		// Unknown replay source: keep it in history but do not touch state.
		m.recordSkipped(e, ReasonNoOriginal)
		return StatusSkipped
	}

	// Late result for an already decided slot: move into history and keep
	// the existing final confirmation unchanged.
	if _, ok := m.active[e.SlotName]; ok {
		m.appendHistory(e, StatusReplayed, ReasonLateResult)
		return StatusReplayed
	}

	// Slot no longer active: still record that the replay was folded away.
	m.appendHistory(e, StatusReplayed, ReasonReplayKept)
	return StatusReplayed
}

func (m *Manager) recordSkipped(e simulator.Entry, reason string) {
	item := m.appendHistory(e, StatusSkipped, reason)
	m.skipped = append(m.skipped, item)
}

// appendHistory stores one immutable record. Re-seen entry ids update the
// existing record instead of duplicating it, preserving first reason/source.
func (m *Manager) appendHistory(e simulator.Entry, status, reason string) HistoryItem {
	m.seenIDs[e.EntryID] = true
	if idx, ok := m.historyByID[e.EntryID]; ok {
		m.history[idx].TimesSeen++
		m.history[idx].LatestAt = e.At
		return m.history[idx]
	}
	item := HistoryItem{
		EntryID:   e.EntryID,
		SlotName:  e.SlotName,
		Kind:      e.Kind,
		Source:    e.Source,
		Status:    status,
		Reason:    reason,
		At:        e.At,
		LatestAt:  e.At,
		TimesSeen: 1,
	}
	m.historyByID[e.EntryID] = len(m.history)
	m.history = append(m.history, item)
	return item
}

// ResolveRepair promotes one repair item into the active decision, replacing
// the current confirmation for that slot after explicit human repair.
func (m *Manager) ResolveRepair(entryID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i, item := range m.repair {
		if item.EntryID != entryID {
			continue
		}
		m.active[item.SlotName] = Decision{
			SlotName: item.SlotName,
			EntryID:  item.EntryID,
			Kind:     simulator.KindUpsert,
			Content:  item.Content,
			Layer:    1,
			Version:  1,
			At:       item.At,
		}
		m.repair = append(m.repair[:i], m.repair[i+1:]...)
		if idx, ok := m.historyByID[entryID]; ok {
			m.history[idx].Status = StatusApplied
			m.history[idx].Reason = ""
		}
		m.revision++
		return true
	}
	return false
}
