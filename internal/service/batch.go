package service

import (
	"fmt"

	"github.com/local/multitab-audit/internal/store"
)

func (s *Service) CreateBatch(in CreateBatchInput) (*store.Batch, error) {
	if in.Name == "" {
		return nil, fmt.Errorf("%w: name is required", ErrValidation)
	}
	seen := map[string]bool{}
	records := make([]*store.Record, 0, len(in.Records))
	for _, r := range in.Records {
		if r.ID == "" {
			return nil, fmt.Errorf("%w: record id is required", ErrValidation)
		}
		if seen[r.ID] {
			return nil, fmt.Errorf("%w: duplicate record id %q", ErrValidation, r.ID)
		}
		seen[r.ID] = true
		records = append(records, &store.Record{
			ID:       r.ID,
			Content:  r.Content,
			Category: r.Category,
		})
	}

	s.store.Lock()
	defer s.store.Unlock()
	batch := &store.Batch{
		ID:        s.newID("batch"),
		Name:      in.Name,
		Records:   records,
		CreatedAt: s.now(),
	}
	for _, rec := range records {
		rec.BatchID = batch.ID
	}
	s.store.Snapshot().Batches[batch.ID] = batch
	if err := s.store.Persist(); err != nil {
		return nil, err
	}
	return batch, nil
}

func (s *Service) GetBatch(batchID string) (*store.Batch, error) {
	s.store.RLock()
	defer s.store.RUnlock()
	return s.mustBatch(batchID)
}

func (s *Service) ListBatches() []*store.Batch {
	s.store.RLock()
	defer s.store.RUnlock()
	out := make([]*store.Batch, 0, len(s.store.Snapshot().Batches))
	for _, b := range s.store.Snapshot().Batches {
		out = append(out, b)
	}
	return out
}

// AddRecords appends records to an existing batch. Windows reconnecting later
// are told about exactly these new records so they can classify them first.
func (s *Service) AddRecords(batchID string, in []RecordInput) ([]*store.Record, error) {
	s.store.Lock()
	defer s.store.Unlock()
	batch, err := s.mustBatch(batchID)
	if err != nil {
		return nil, err
	}
	existing := map[string]bool{}
	for _, rec := range batch.Records {
		existing[rec.ID] = true
	}
	added := make([]*store.Record, 0, len(in))
	for _, r := range in {
		if r.ID == "" {
			return nil, fmt.Errorf("%w: record id is required", ErrValidation)
		}
		if existing[r.ID] {
			return nil, fmt.Errorf("%w: record %q already exists", ErrValidation, r.ID)
		}
		existing[r.ID] = true
		rec := &store.Record{
			ID:       r.ID,
			BatchID:  batch.ID,
			Content:  r.Content,
			Category: r.Category,
		}
		batch.Records = append(batch.Records, rec)
		added = append(added, rec)
	}
	if err := s.store.Persist(); err != nil {
		return nil, err
	}
	return added, nil
}
