package service

import "github.com/local/multitab-audit/internal/store"

// Adjudicate records a user ruling for one record. Rulings are keyed by
// (batch, record), so switching to another batch can never carry a ruling
// over. Filtering does not reach this method: callers always pass explicit
// record ids, therefore hidden items are never adjudicated implicitly.
func (s *Service) Adjudicate(batchID string, in AdjudicateInput) (*store.Adjudication, error) {
	if in.RecordID == "" {
		return nil, errValidation("record_id is required")
	}
	switch in.Action {
	case "accept", "reject", "restore":
	default:
		return nil, errValidation("action must be accept, reject or restore")
	}
	s.store.Lock()
	defer s.store.Unlock()
	batch, err := s.mustBatch(batchID)
	if err != nil {
		return nil, err
	}
	rec, err := s.recordByID(batch, in.RecordID)
	if err != nil {
		return nil, err
	}
	if in.Action == "accept" && in.Source != "" {
		if _, _, ok := s.currentChoice(in.Source, in.RecordID); !ok {
			return nil, errValidation("window %q has no classification to accept", in.Source)
		}
	}
	category := in.Category
	if in.Action == "restore" {
		category = rec.Category
	}
	adj := &store.Adjudication{
		RecordID:  in.RecordID,
		Action:    in.Action,
		Category:  category,
		Source:    in.Source,
		Reason:    in.Reason,
		UpdatedAt: s.now(),
	}
	if s.store.Snapshot().Adjudications[batchID] == nil {
		s.store.Snapshot().Adjudications[batchID] = map[string]*store.Adjudication{}
	}
	s.store.Snapshot().Adjudications[batchID][in.RecordID] = adj
	if err := s.store.Persist(); err != nil {
		return nil, err
	}
	return adj, nil
}

// RestoreOriginal resets a record back to its source classification. It keeps
// every window's raw evidence in place and clears the ruling so the original
// disagreement is visible again.
func (s *Service) RestoreOriginal(batchID, recordID, reason string) (*store.Adjudication, error) {
	return s.Adjudicate(batchID, AdjudicateInput{
		RecordID: recordID,
		Action:   "restore",
		Reason:   reason,
	})
}

type BulkResult struct {
	Applied       []string              `json:"applied"`
	Adjudications []*store.Adjudication `json:"adjudications"`
}

// AdjudicateMany applies one ruling to an explicit list of record ids. The
// ids must be supplied explicitly; filtered-out ids are simply absent and are
// never touched.
func (s *Service) AdjudicateMany(batchID string, ids []string, action, reason string) (*BulkResult, error) {
	if len(ids) == 0 {
		return nil, errValidation("record_ids are required")
	}
	result := &BulkResult{}
	for _, id := range ids {
		adj, err := s.Adjudicate(batchID, AdjudicateInput{
			RecordID: id,
			Action:   action,
			Reason:   reason,
		})
		if err != nil {
			return nil, err
		}
		result.Applied = append(result.Applied, id)
		result.Adjudications = append(result.Adjudications, adj)
	}
	return result, nil
}

func (s *Service) ListAdjudications(batchID string) (map[string]*store.Adjudication, error) {
	s.store.RLock()
	defer s.store.RUnlock()
	if _, err := s.mustBatch(batchID); err != nil {
		return nil, err
	}
	out := map[string]*store.Adjudication{}
	for id, adj := range s.store.Snapshot().Adjudications[batchID] {
		copy := *adj
		out[id] = &copy
	}
	return out, nil
}
