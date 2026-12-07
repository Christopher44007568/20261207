package contractapi

import (
	"fmt"
	"sort"
)

func cloneRecordSlice(records []Record) []Record {
	result := make([]Record, 0, len(records))
	for _, record := range records {
		result = append(result, cloneRecord(record))
	}
	return result
}

func (s *Store) Rollback(checkpointID string) (RollbackResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	checkpoint, ok := s.checkpoints[checkpointID]
	if !ok {
		return RollbackResponse{}, notFound(fmt.Sprintf("checkpoint %q was not found", checkpointID))
	}

	checkpointRecords := make(map[string]Record, len(checkpoint.Records))
	for _, record := range checkpoint.Records {
		checkpointRecords[record.ID] = record
	}

	currentIDs := make([]string, 0, len(s.records))
	for id := range s.records {
		currentIDs = append(currentIDs, id)
	}
	sort.Strings(currentIDs)

	merged := make([]Record, 0, len(s.records)+len(checkpoint.Records))
	preserved := make([]PreservedRecord, 0)
	restoredIDs := make([]string, 0)

	for _, id := range currentIDs {
		current := s.records[id]
		checkpointRecord, existsInCheckpoint := checkpointRecords[id]
		if !existsInCheckpoint {
			merged = append(merged, cloneRecord(current))
			preserved = append(preserved, PreservedRecord{
				ID:            id,
				Reason:        "created_after_checkpoint",
				RecordVersion: current.Version,
				UpdatedAt:     current.UpdatedAt,
			})
			continue
		}

		newerThanCheckpoint := current.Version > checkpointRecord.Version ||
			current.UpdatedAt.After(checkpointRecord.UpdatedAt)
		if newerThanCheckpoint {
			merged = append(merged, cloneRecord(current))
			preserved = append(preserved, PreservedRecord{
				ID:                id,
				Reason:            "newer_than_checkpoint",
				CheckpointVersion: checkpointRecord.Version,
				RecordVersion:     current.Version,
				UpdatedAt:         current.UpdatedAt,
			})
		} else {
			merged = append(merged, cloneRecord(checkpointRecord))
			restoredIDs = append(restoredIDs, id)
		}
	}

	for _, checkpointRecord := range checkpoint.Records {
		if _, exists := s.records[checkpointRecord.ID]; exists {
			continue
		}
		merged = append(merged, cloneRecord(checkpointRecord))
		restoredIDs = append(restoredIDs, checkpointRecord.ID)
	}

	sort.Slice(merged, func(i, j int) bool { return merged[i].ID < merged[j].ID })
	s.records = make(map[string]Record, len(merged))
	for _, record := range merged {
		s.records[record.ID] = record
	}
	s.contract = cloneContract(checkpoint.Contract)
	s.revision++
	history := s.appendHistory(HistoryEntry{
		Type:         "rollback",
		CheckpointID: checkpoint.ID,
		Message:      fmt.Sprintf("preserved=%d restored=%d", len(preserved), len(restoredIDs)),
	})

	return RollbackResponse{
		OK:                true,
		CheckpointID:      checkpoint.ID,
		CheckpointLabel:   checkpoint.Label,
		RollbackRevision:  s.revision,
		RestoredContract:  cloneContract(s.contract),
		Preserved:         preserved,
		RestoredRecordIDs: restoredIDs,
		Records:           cloneRecordSlice(merged),
		History:           history,
	}, nil
}
