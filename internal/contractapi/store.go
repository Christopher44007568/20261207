package contractapi

import (
	"fmt"
	"sort"
	"sync"
	"time"
)

type StoreError struct {
	Status  int
	Code    string
	Message string
}

func (e *StoreError) Error() string {
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

func badRequest(message string) *StoreError {
	return &StoreError{Status: 400, Code: "BAD_REQUEST", Message: message}
}

func conflict(message string) *StoreError {
	return &StoreError{Status: 409, Code: "VERSION_CONFLICT", Message: message}
}

func notFound(message string) *StoreError {
	return &StoreError{Status: 404, Code: "NOT_FOUND", Message: message}
}

func DefaultContract() ContractConfig {
	return ContractConfig{
		EventContractVersion: 2,
		BindingProfile:       "versioned-source-bindings",
		RelayKeys:            []string{"catalog:selection->workspace:selection"},
	}
}

type Store struct {
	mu          sync.Mutex
	now         func() time.Time
	sequence    uint64
	revision    int64
	contract    ContractConfig
	records     map[string]Record
	checkpoints map[string]Checkpoint
	history     []HistoryEntry
}

func NewStore() *Store {
	return &Store{
		now:         time.Now,
		contract:    DefaultContract(),
		records:     make(map[string]Record),
		checkpoints: make(map[string]Checkpoint),
		history:     make([]HistoryEntry, 0),
	}
}

func (s *Store) nextID(prefix string) string {
	s.sequence++
	return fmt.Sprintf("%s_%d_%d", prefix, s.now().UnixNano(), s.sequence)
}

func cloneContract(input ContractConfig) ContractConfig {
	result := input
	if input.RelayKeys != nil {
		result.RelayKeys = append([]string(nil), input.RelayKeys...)
	}
	return result
}

func cloneRecord(input Record) Record {
	return input
}

func sortedRecords(records map[string]Record) []Record {
	result := make([]Record, 0, len(records))
	for _, record := range records {
		result = append(result, cloneRecord(record))
	}
	sort.Slice(result, func(i, j int) bool { return result[i].ID < result[j].ID })
	return result
}

func (s *Store) appendHistory(entry HistoryEntry) HistoryEntry {
	if entry.ID == "" {
		entry.ID = s.nextID("hist")
	}
	if entry.At.IsZero() {
		entry.At = s.now().UTC()
	}
	if entry.Revision == 0 {
		entry.Revision = s.revision
	}
	s.history = append(s.history, entry)
	if len(s.history) > 200 {
		s.history = s.history[len(s.history)-200:]
	}
	return entry
}

func (s *Store) State() StateDTO {
	s.mu.Lock()
	defer s.mu.Unlock()
	history := make([]HistoryEntry, 0, len(s.history))
	history = append(history, s.history...)
	if len(history) > 50 {
		history = history[len(history)-50:]
	}
	return StateDTO{
		Revision:        s.revision,
		Contract:        cloneContract(s.contract),
		Records:         sortedRecords(s.records),
		CheckpointCount: len(s.checkpoints),
		History:         history,
	}
}

func (s *Store) ListCheckpoints() []Checkpoint {
	s.mu.Lock()
	defer s.mu.Unlock()
	result := make([]Checkpoint, 0, len(s.checkpoints))
	for _, checkpoint := range s.checkpoints {
		checkpoint.Contract = cloneContract(checkpoint.Contract)
		checkpoint.Records = append([]Record(nil), checkpoint.Records...)
		result = append(result, checkpoint)
	}
	sort.Slice(result, func(i, j int) bool { return result[i].CreatedAt.After(result[j].CreatedAt) })
	return result
}

func (s *Store) CreateCheckpoint(request CreateCheckpointRequest) Checkpoint {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := request.ID
	if id == "" {
		id = s.nextID("cp")
	}
	label := request.Label
	if label == "" {
		label = fmt.Sprintf("检查点 %d", len(s.checkpoints)+1)
	}
	checkpoint := Checkpoint{
		ID:        id,
		Label:     label,
		CreatedAt: s.now().UTC(),
		Revision:  s.revision,
		Contract:  cloneContract(s.contract),
		Records:   sortedRecords(s.records),
	}
	s.checkpoints[id] = checkpoint
	s.appendHistory(HistoryEntry{Type: "checkpoint-created", CheckpointID: id, Message: label})
	return checkpoint
}

func (s *Store) Modify(request ModifyRequest) (ModifyResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if request.ExpectedRevision != nil && *request.ExpectedRevision != s.revision {
		return ModifyResponse{}, conflict(fmt.Sprintf("expected revision %d, current %d", *request.ExpectedRevision, s.revision))
	}
	source := request.Source
	if source == "" {
		source = "component-self-loop"
	}

	switch request.Kind {
	case "contract":
		if request.Contract == nil {
			return ModifyResponse{}, badRequest("contract patch is required")
		}
		if request.Contract.EventContractVersion != nil {
			s.contract.EventContractVersion = *request.Contract.EventContractVersion
		}
		if request.Contract.BindingProfile != nil {
			s.contract.BindingProfile = *request.Contract.BindingProfile
		}
		if request.Contract.RelayKeys != nil {
			s.contract.RelayKeys = append([]string(nil), *request.Contract.RelayKeys...)
		}
		s.revision++
		history := s.appendHistory(HistoryEntry{Type: "contract-updated", Source: source})
		return ModifyResponse{Revision: s.revision, Contract: cloneContract(s.contract), History: history}, nil

	case "record":
		if request.Record == nil || request.Record.ID == "" {
			return ModifyResponse{}, badRequest("record.id is required")
		}
		id := request.Record.ID
		existing := s.records[id]
		if request.ExpectedRecordVersion != nil && *request.ExpectedRecordVersion != existing.Version {
			return ModifyResponse{}, conflict(fmt.Sprintf("record %s expected version %d, current %d", id, *request.ExpectedRecordVersion, existing.Version))
		}
		record := Record{
			ID:        id,
			Value:     request.Record.Value,
			Version:   existing.Version + 1,
			UpdatedAt: s.now().UTC(),
			Source:    source,
		}
		s.records[id] = record
		s.revision++
		history := s.appendHistory(HistoryEntry{
			Type:          "record-updated",
			RecordID:      id,
			RecordVersion: record.Version,
			Source:        source,
		})
		stored := cloneRecord(record)
		return ModifyResponse{Revision: s.revision, Contract: cloneContract(s.contract), Record: &stored, History: history}, nil

	default:
		return ModifyResponse{}, badRequest("kind must be contract or record")
	}
}
