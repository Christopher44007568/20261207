package service

import (
	"sort"
	"time"

	"github.com/local/multitab-audit/internal/store"
)

func (s *Service) RegisterWindow(in RegisterWindowInput) (*store.Window, error) {
	if in.BatchID == "" {
		return nil, errValidation("batch_id is required")
	}
	s.store.Lock()
	defer s.store.Unlock()
	if _, err := s.mustBatch(in.BatchID); err != nil {
		return nil, err
	}
	window := &store.Window{
		ID:              s.newID("win"),
		Name:            in.Name,
		BatchID:         in.BatchID,
		Online:          true,
		LastHeartbeatAt: s.now(),
		CreatedAt:       s.now(),
	}
	if window.Name == "" {
		window.Name = window.ID
	}
	s.store.Snapshot().Windows[window.ID] = window
	s.store.Snapshot().Submissions[window.ID] = nil
	if err := s.store.Persist(); err != nil {
		return nil, err
	}
	return window, nil
}

func (s *Service) Heartbeat(windowID string) (*store.Window, error) {
	s.store.Lock()
	defer s.store.Unlock()
	window, err := s.mustWindow(windowID)
	if err != nil {
		return nil, err
	}
	window.Online = true
	window.LastHeartbeatAt = s.now()
	if err := s.store.Persist(); err != nil {
		return nil, err
	}
	return window, nil
}

// MarkOffline preserves the window's last confirmed classifications; nothing
// is deleted or overwritten while it is away.
func (s *Service) MarkOffline(windowID string) (*store.Window, error) {
	s.store.Lock()
	defer s.store.Unlock()
	window, err := s.mustWindow(windowID)
	if err != nil {
		return nil, err
	}
	window.Online = false
	if err := s.store.Persist(); err != nil {
		return nil, err
	}
	return window, nil
}

// SweepOffline flips windows whose last heartbeat is older than the timeout.
func (s *Service) SweepOffline(timeout time.Duration) []string {
	s.store.Lock()
	defer s.store.Unlock()
	cutoff := s.now().Add(-timeout)
	var flipped []string
	for _, window := range s.store.Snapshot().Windows {
		if window.Online && window.LastHeartbeatAt.Before(cutoff) {
			window.Online = false
			flipped = append(flipped, window.ID)
		}
	}
	if len(flipped) > 0 {
		_ = s.store.Persist()
	}
	return flipped
}

// Reconnect marks a window online again and returns exactly what it must
// reconcile first: records added while it was away, records it never
// classified, and any stale-merge notices accumulated meanwhile.
func (s *Service) Reconnect(windowID string) (*ReconnectReport, error) {
	s.store.Lock()
	defer s.store.Unlock()
	window, err := s.mustWindow(windowID)
	if err != nil {
		return nil, err
	}
	batch, err := s.mustBatch(window.BatchID)
	if err != nil {
		return nil, err
	}
	window.Online = true
	window.LastHeartbeatAt = s.now()

	classified := map[string]bool{}
	for _, sub := range s.store.Snapshot().Submissions[windowID] {
		for _, c := range sub.Classifications {
			classified[c.RecordID] = true
		}
	}
	var newRecords []store.Record
	var pending []string
	for _, rec := range batch.Records {
		if !classified[rec.ID] {
			// Records beyond the last confirmed version were added/handled
			// while the window was away and must be re-checked first.
			newRecords = append(newRecords, *rec)
			pending = append(pending, rec.ID)
		}
	}
	report := &ReconnectReport{
		Window:           s.windowStatus(window),
		NewRecords:       newRecords,
		PendingRecordIDs: pending,
		StaleNotices:     append([]store.StaleNotice(nil), window.StaleNotices...),
	}
	if err := s.store.Persist(); err != nil {
		return nil, err
	}
	return report, nil
}

func (s *Service) windowStatus(window *store.Window) WindowStatus {
	idsMap := map[string]bool{}
	var ids []string
	ver := 0
	for _, sub := range s.store.Snapshot().Submissions[window.ID] {
		ver = sub.Version
		for _, c := range sub.Classifications {
			if !idsMap[c.RecordID] {
				idsMap[c.RecordID] = true
				ids = append(ids, c.RecordID)
			}
		}
	}
	sort.Strings(ids)
	return WindowStatus{
		ID:                  window.ID,
		Name:                window.Name,
		Online:              window.Online,
		LastHeartbeatAt:     window.LastHeartbeatAt,
		LastConfirmedVer:    window.LastConfirmedVer,
		CurrentVersion:      ver,
		ClassifiedRecordIDs: ids,
		StaleNotices:        append([]store.StaleNotice(nil), window.StaleNotices...),
	}
}

func (s *Service) ListWindows(batchID string) ([]WindowStatus, error) {
	s.store.RLock()
	defer s.store.RUnlock()
	if _, err := s.mustBatch(batchID); err != nil {
		return nil, err
	}
	var out []WindowStatus
	for _, window := range s.store.Snapshot().Windows {
		if window.BatchID == batchID {
			out = append(out, s.windowStatus(window))
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, nil
}
