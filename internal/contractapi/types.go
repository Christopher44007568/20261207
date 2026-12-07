package contractapi

import "time"

const (
	DefaultAddr           = "127.0.0.1:18025"
	ChecksumAlgorithm     = "sha256-canonical-items-v1"
	SampleEndpoint        = "/api/contract/self-loop/sample"
	SelfLoopStateEndpoint = "/api/self-loop/state"
)

type Item struct {
	ID         string `json:"id"`
	Label      string `json:"label"`
	Category   string `json:"category"`
	Quantity   int    `json:"quantity"`
	Selectable bool   `json:"selectable"`
}

type Dependency struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	Endpoint  string `json:"endpoint,omitempty"`
	EventType string `json:"eventType,omitempty"`
	Version   int    `json:"version,omitempty"`
	Status    string `json:"status"`
	Expected  string `json:"expected,omitempty"`
	Owner     string `json:"owner,omitempty"`
	Message   string `json:"message,omitempty"`
}

type Gap struct {
	ID           string         `json:"id"`
	At           time.Time      `json:"at"`
	Code         string         `json:"code"`
	Severity     string         `json:"severity"`
	Category     string         `json:"category"`
	Message      string         `json:"message"`
	ComponentID  string         `json:"componentId,omitempty"`
	DependencyID string         `json:"dependencyId,omitempty"`
	Details      map[string]any `json:"details,omitempty"`
}

type SampleResponse struct {
	ComponentID       string       `json:"componentId"`
	ContractType      string       `json:"contractType"`
	Version           int          `json:"version"`
	SelectionID       string       `json:"selectionId"`
	CatalogID         string       `json:"catalogId"`
	ItemCount         int          `json:"itemCount"`
	DataStatus        string       `json:"dataStatus"`
	Placeholder       bool         `json:"placeholder"`
	Provenance        string       `json:"provenance,omitempty"`
	Checksum          string       `json:"checksum"`
	ChecksumAlgorithm string       `json:"checksumAlgorithm"`
	GeneratedAt       time.Time    `json:"generatedAt"`
	Items             []Item       `json:"items"`
	Dependencies      []Dependency `json:"dependencies"`
	Gaps              []Gap        `json:"gaps,omitempty"`
}

type ContractConfig struct {
	EventContractVersion int      `json:"eventContractVersion"`
	BindingProfile       string   `json:"bindingProfile"`
	RelayKeys            []string `json:"relayKeys"`
}

type Record struct {
	ID        string    `json:"id"`
	Value     any       `json:"value"`
	Version   int64     `json:"version"`
	UpdatedAt time.Time `json:"updatedAt"`
	Source    string    `json:"source"`
}

type Checkpoint struct {
	ID        string         `json:"id"`
	Label     string         `json:"label"`
	CreatedAt time.Time      `json:"createdAt"`
	Revision  int64          `json:"revision"`
	Contract  ContractConfig `json:"contract"`
	Records   []Record       `json:"records"`
}

type HistoryEntry struct {
	ID            string    `json:"id"`
	At            time.Time `json:"at"`
	Type          string    `json:"type"`
	Revision      int64     `json:"revision"`
	CheckpointID  string    `json:"checkpointId,omitempty"`
	RecordID      string    `json:"recordId,omitempty"`
	RecordVersion int64     `json:"recordVersion,omitempty"`
	Source        string    `json:"source,omitempty"`
	Message       string    `json:"message,omitempty"`
}

type StateDTO struct {
	Revision        int64          `json:"revision"`
	Contract        ContractConfig `json:"contract"`
	Records         []Record       `json:"records"`
	CheckpointCount int            `json:"checkpointCount"`
	History         []HistoryEntry `json:"history"`
}

type CreateCheckpointRequest struct {
	Label string `json:"label"`
	ID    string `json:"id"`
}

type ContractPatch struct {
	EventContractVersion *int      `json:"eventContractVersion"`
	BindingProfile       *string   `json:"bindingProfile"`
	RelayKeys            *[]string `json:"relayKeys"`
}

type RecordInput struct {
	ID    string `json:"id"`
	Value any    `json:"value"`
}

type ModifyRequest struct {
	Kind                  string         `json:"kind"`
	Source                string         `json:"source"`
	ExpectedRevision      *int64         `json:"expectedRevision"`
	Contract              *ContractPatch `json:"contract"`
	Record                *RecordInput   `json:"record"`
	ExpectedRecordVersion *int64         `json:"expectedRecordVersion"`
}

type ModifyResponse struct {
	Revision int64          `json:"revision"`
	Contract ContractConfig `json:"contract"`
	Record   *Record        `json:"record,omitempty"`
	History  HistoryEntry   `json:"history"`
}

type PreservedRecord struct {
	ID                string    `json:"id"`
	Reason            string    `json:"reason"`
	CheckpointVersion int64     `json:"checkpointVersion,omitempty"`
	RecordVersion     int64     `json:"recordVersion"`
	UpdatedAt         time.Time `json:"updatedAt"`
}

type RollbackResponse struct {
	OK                bool              `json:"ok"`
	CheckpointID      string            `json:"checkpointId"`
	CheckpointLabel   string            `json:"checkpointLabel"`
	RollbackRevision  int64             `json:"rollbackRevision"`
	RestoredContract  ContractConfig    `json:"restoredContract"`
	Preserved         []PreservedRecord `json:"preserved"`
	RestoredRecordIDs []string          `json:"restoredRecordIds"`
	Records           []Record          `json:"records"`
	History           HistoryEntry      `json:"history"`
}

type ErrorResponse struct {
	Error  string `json:"error"`
	Code   string `json:"code"`
	Status int    `json:"status"`
}
