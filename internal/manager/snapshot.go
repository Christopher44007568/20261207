package manager

import "sort"

// Snapshot returns an immutable projection plus two synchronized views.
// Both views ("queue" and "history") are derived from the same revision so
// skipped items always show reason and source in either view.
func (m *Manager) Snapshot() Snapshot {
	m.mu.Lock()
	defer m.mu.Unlock()

	declared := make([]string, 0, len(m.declared))
	for name := range m.declared {
		declared = append(declared, name)
	}
	sort.Strings(declared)

	active := make(map[string]Decision, len(m.active))
	for k, v := range m.active {
		active[k] = v
	}

	history := append([]HistoryItem{}, m.history...)
	repair := append([]RepairItem{}, m.repair...)
	skipped := append([]HistoryItem{}, m.skipped...)
	sort.SliceStable(history, func(i, j int) bool { return history[i].At < history[j].At })
	sort.SliceStable(skipped, func(i, j int) bool { return skipped[i].At < skipped[j].At })

	queueView := View{
		Name:     "queue",
		Active:   cloneActive(active),
		History:  history,
		ToRepair: append([]RepairItem(nil), repair...),
		Skipped:  append([]HistoryItem(nil), skipped...),
		Revision: m.revision,
	}
	historyView := View{
		Name:     "history",
		Active:   cloneActive(active),
		History:  history,
		ToRepair: append([]RepairItem(nil), repair...),
		Skipped:  append([]HistoryItem(nil), skipped...),
		Revision: m.revision,
	}

	return Snapshot{
		DeclaredSlots: declared,
		Active:        active,
		History:       history,
		ToRepair:      repair,
		Skipped:       skipped,
		Views:         []View{queueView, historyView},
		Revision:      m.revision,
	}
}

// SkippedBySource lets the history view group skipped entries while keeping
// the same underlying records as the queue view.
func (m *Manager) SkippedBySource() map[string][]HistoryItem {
	snap := m.Snapshot()
	grouped := map[string][]HistoryItem{}
	for _, item := range snap.Skipped {
		grouped[item.Source] = append(grouped[item.Source], item)
	}
	return grouped
}

func cloneActive(in map[string]Decision) map[string]Decision {
	out := make(map[string]Decision, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}
