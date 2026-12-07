package domain

import "time"

// OperationKind is the lifecycle mutation represented by a queue item.
type OperationKind string

const (
	KindCreate OperationKind = "create"
	KindUpdate OperationKind = "update"
	KindDelete OperationKind = "delete"
)

// OperationStatus is the persisted state machine of one operation identity.
type OperationStatus string

const (
	StatusQueued    OperationStatus = "queued"
	StatusRunning   OperationStatus = "running"
	StatusSucceeded OperationStatus = "succeeded"
	StatusFailed    OperationStatus = "failed"
	StatusPaused    OperationStatus = "paused"
	StatusDiscarded OperationStatus = "discarded"
	StatusStale     OperationStatus = "stale"
	StatusBlocked   OperationStatus = "blocked"
)

// GroupStatus describes an independently controlled dependency branch.
type GroupStatus string

const (
	GroupActive    GroupStatus = "active"
	GroupPaused    GroupStatus = "paused"
	GroupDiscarded GroupStatus = "discarded"
	GroupCompleted GroupStatus = "completed"
)

// Failure stores the last recoverable or terminal replay failure.
type Failure struct {
	Code           string    `json:"code"`
	Message        string    `json:"message"`
	HTTPStatus     int       `json:"httpStatus,omitempty"`
	Attempt        int       `json:"attempt"`
	Retryable      bool      `json:"retryable"`
	Timeout        bool      `json:"timeout,omitempty"`
	CurrentVersion int64     `json:"currentVersion,omitempty"`
	RecordID       string    `json:"recordId,omitempty"`
	At             time.Time `json:"at"`
}

// Receipt is the stable server acknowledgement for an operation identity.
type Receipt struct {
	OperationID string        `json:"operationId"`
	RecordID    string        `json:"recordId"`
	Kind        OperationKind `json:"kind"`
	Version     int64         `json:"version"`
	Applied     bool          `json:"applied"`
	Duplicate   bool          `json:"duplicate"`
	Attempt     int           `json:"attempt"`
	AuditID     string        `json:"auditId"`
	ServerTime  time.Time     `json:"serverTime"`
}

// Operation is one deduplicated offline change request.
type Operation struct {
	ID             string          `json:"id"`
	GroupID        string          `json:"groupId"`
	Name           string          `json:"name,omitempty"`
	RecordID       string          `json:"recordId"`
	Kind           OperationKind   `json:"kind"`
	Fields         map[string]any  `json:"fields,omitempty"`
	BaseVersion    int64           `json:"baseVersion"`
	Dependencies   []string        `json:"dependencies,omitempty"`
	Sequence       int64           `json:"sequence"`
	Status         OperationStatus `json:"status"`
	Attempts       int             `json:"attempts"`
	PauseRequested bool            `json:"pauseRequested,omitempty"`
	CreatedAt      time.Time       `json:"createdAt"`
	UpdatedAt      time.Time       `json:"updatedAt"`
	StartedAt      *time.Time      `json:"startedAt,omitempty"`
	FinishedAt     *time.Time      `json:"finishedAt,omitempty"`
	LastError      *Failure        `json:"lastError,omitempty"`
	Receipt        *Receipt        `json:"receipt,omitempty"`
}

// Group is a branch that can be paused, resumed, or discarded independently.
type Group struct {
	ID        string      `json:"id"`
	Name      string      `json:"name"`
	Status    GroupStatus `json:"status"`
	CreatedAt time.Time   `json:"createdAt"`
	UpdatedAt time.Time   `json:"updatedAt"`
}

// Cursor is the last confirmed position inside one group/branch.
type Cursor struct {
	OperationID string    `json:"operationId"`
	Sequence    int64     `json:"sequence"`
	Version     int64     `json:"version,omitempty"`
	ConfirmedAt time.Time `json:"confirmedAt"`
}

// Checkpoint is restored after a refresh or process restart.
type Checkpoint struct {
	LastOperationID string            `json:"lastOperationId,omitempty"`
	LastGroupID     string            `json:"lastGroupId,omitempty"`
	LastSequence    int64             `json:"lastSequence"`
	ConfirmedAt     time.Time         `json:"confirmedAt,omitempty"`
	Cursors         map[string]Cursor `json:"cursors,omitempty"`
}

// DiskReceipt proves that a state snapshot reached durable storage.
type DiskReceipt struct {
	Path    string    `json:"path"`
	Bytes   int64     `json:"bytes"`
	SHA256  string    `json:"sha256"`
	SavedAt time.Time `json:"savedAt"`
	Synced  bool      `json:"synced"`
}

// State is the complete recoverable queue snapshot.
type State struct {
	SchemaVersion int               `json:"schemaVersion"`
	QueueID       string            `json:"queueId"`
	Operations    []*Operation      `json:"operations"`
	Groups        map[string]*Group `json:"groups"`
	Checkpoint    Checkpoint        `json:"checkpoint"`
	Disk          *DiskReceipt      `json:"disk,omitempty"`
	CreatedAt     time.Time         `json:"createdAt"`
	UpdatedAt     time.Time         `json:"updatedAt"`
}

// AuditEvent is append-only evidence, including results accepted after unmount.
type AuditEvent struct {
	ID          string         `json:"id"`
	At          time.Time      `json:"at"`
	Kind        string         `json:"kind"`
	EntryID     string         `json:"entryId,omitempty"`
	StageID     string         `json:"stageId,omitempty"`
	GroupID     string         `json:"groupId,omitempty"`
	OperationID string         `json:"operationId,omitempty"`
	Message     string         `json:"message"`
	Mounted     *bool          `json:"mounted,omitempty"`
	Details     map[string]any `json:"details,omitempty"`
}

// Terminal reports whether an operation no longer participates in scheduling.
func (o *Operation) Terminal() bool {
	switch o.Status {
	case StatusSucceeded, StatusDiscarded, StatusStale:
		return true
	default:
		return false
	}
}

// Runnable reports whether a replay may select the operation.
func (o *Operation) Runnable() bool {
	return o.Status == StatusQueued || o.Status == StatusFailed
}
