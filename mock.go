package offlinepack

import (
	"sort"
	"time"
)

type MockFault struct {
	QueueItemID   string `json:"queueItemId"`
	InstructionID string `json:"instructionId"`
	MaterialID    string `json:"materialId,omitempty"`
	Version       int    `json:"version,omitempty"`
	Code          string `json:"code"`
	Message       string `json:"message"`
}

type OfflineReviewPayload struct {
	Schema            string                 `json:"schema"`
	Stage             string                 `json:"stage"`
	Service           string                 `json:"service"`
	GeneratedAt       time.Time              `json:"generatedAt"`
	Queue             Queue                  `json:"queue"`
	QueueItems        []QueueItem            `json:"queueItems"`
	Materials         []Material             `json:"materials"`
	MaterialVersions  []MaterialVersion      `json:"materialVersions"`
	Instructions      []Instruction          `json:"instructions"`
	ReferenceGraph    map[string][]Reference `json:"referenceGraph"`
	ValidationRecords []ValidationRecord     `json:"validationRecords"`
	History           []HistoryEntry         `json:"history"`
	SimulatedFaults   []MockFault            `json:"simulatedFaults"`
	RequiredMetadata  map[string]string      `json:"requiredMetadata"`
}

// OfflineReviewMock returns the structured mock contract consumed by the
// offline review stage during local testing.
func (e *Engine) OfflineReviewMock() OfflineReviewPayload {
	state := e.State()
	payload := OfflineReviewPayload{
		Schema:            "offline-approval-material-queue/v1",
		Stage:             "offline-review",
		Service:           "offline-pack-local",
		GeneratedAt:       e.now(),
		Queue:             state.Queue,
		ReferenceGraph:    map[string][]Reference{},
		ValidationRecords: append([]ValidationRecord(nil), state.Records...),
		History:           append([]HistoryEntry(nil), state.History...),
		RequiredMetadata: map[string]string{
			"queueId":     state.Queue.ID,
			"queueName":   state.Queue.Name,
			"timezone":    "Asia/Shanghai",
			"mockDataset": "uid5-0042",
		},
	}

	for _, id := range state.Queue.Order {
		if item := state.Queue.Items[id]; item != nil {
			payload.QueueItems = append(payload.QueueItems, *item)
		}
	}

	materialIDs := make([]string, 0, len(state.Materials))
	for id := range state.Materials {
		materialIDs = append(materialIDs, id)
	}
	sort.Strings(materialIDs)
	for _, id := range materialIDs {
		payload.Materials = append(payload.Materials, *state.Materials[id])
		payload.MaterialVersions = append(payload.MaterialVersions, state.Versions[id]...)
	}

	instructionIDs := make([]string, 0, len(state.Instructions))
	for id := range state.Instructions {
		instructionIDs = append(instructionIDs, id)
	}
	sort.Strings(instructionIDs)
	for _, id := range instructionIDs {
		ins := state.Instructions[id]
		payload.Instructions = append(payload.Instructions, *ins)
		payload.ReferenceGraph[id] = append([]Reference(nil), ins.References...)
	}

	latestRecord := map[string]ValidationRecord{}
	for _, record := range state.Records {
		if record.InstructionID != "" {
			latestRecord[record.InstructionID] = record
		}
	}
	for _, item := range payload.QueueItems {
		if item.Status != ItemFailed && item.Status != ItemBlocked {
			continue
		}
		fault := MockFault{
			QueueItemID:   item.ID,
			InstructionID: item.InstructionID,
			Code:          item.Status,
			Message:       item.LastError,
		}
		if record, ok := latestRecord[item.InstructionID]; ok {
			for _, check := range record.Checks {
				if !check.OK {
					fault.Code = check.Code
					fault.Message = check.Message
					if check.RefKey != "" {
						if _, err := parseReferenceKey(check.RefKey); err == nil {
							ref := mustParseReferenceKey(check.RefKey)
							fault.MaterialID = ref.MaterialID
							fault.Version = ref.Version
						}
					}
					break
				}
			}
		}
		payload.SimulatedFaults = append(payload.SimulatedFaults, fault)
	}
	return payload
}

func parseReferenceKey(key string) (Reference, error) {
	parts := splitLast(key, "@v")
	if len(parts) != 2 {
		return Reference{}, ErrBadRequest
	}
	version := atoiSafe(parts[1])
	if version <= 0 {
		return Reference{}, ErrBadRequest
	}
	return Reference{MaterialID: parts[0], Version: version}, nil
}

func mustParseReferenceKey(key string) Reference {
	ref, _ := parseReferenceKey(key)
	return ref
}

func splitLast(value, sep string) []string {
	idx := lastIndex(value, sep)
	if idx < 0 {
		return []string{value}
	}
	return []string{value[:idx], value[idx+len(sep):]}
}

func lastIndex(value, sep string) int {
	for i := len(value) - len(sep); i >= 0; i-- {
		if value[i:i+len(sep)] == sep {
			return i
		}
	}
	return -1
}

func atoiSafe(value string) int {
	n := 0
	for _, r := range value {
		if r < '0' || r > '9' {
			return 0
		}
		n = n*10 + int(r-'0')
	}
	return n
}
