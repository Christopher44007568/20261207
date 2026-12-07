// Package arbapi implements the local "database read/write operations" service
// used by the IndexedDB arbitration panel.
//
// The browser owns the durable IndexedDB arbitration store (priority queue,
// lock versions, conflict pairs, idempotency ledger, read-only history).
// This Go sidecar executes versioned read/write operations and returns the
// structured envelopes described below. Every operation runs with its own
// cancellable context, so cancelling one request never affects another.
package arbapi

import (
	"context"
	"encoding/json"
	"time"
)

// ProtocolVersion is the envelope protocol version echoed by every response.
const ProtocolVersion = 2

// Envelope kinds.
const (
	KindAccepted    = "accepted"
	KindReadResult  = "read_result"
	KindWriteResult = "write_result"
	KindWrite       = "write"
	KindRead        = "read"
	KindCanceled    = "canceled"
	KindCancelAck   = "cancel_ack"
	KindError       = "error"
	KindOps         = "ops"
	KindOpStatus    = "op_status"
	KindTargets     = "targets"
	KindFaults      = "faults"
	KindIdentities  = "identities"
	KindHealth      = "health"
)

// Error codes returned in structured error envelopes.
const (
	CodeBadRequest       = "bad_request"
	CodeNotFound         = "not_found"
	CodeWriteFailed      = "write_failed"
	CodeWriteFatal       = "write_fatal"
	CodeVersionConflict  = "version_conflict"
	CodeCanceled         = "canceled"
	CodeFaultUnsupported = "fault_unsupported"
)

// Op statuses.
type OpStatus string

const (
	OpRunning   OpStatus = "running"
	OpSucceeded OpStatus = "succeeded"
	OpFailed    OpStatus = "failed"
	OpCanceled  OpStatus = "canceled"
)

// Fault modes injected by the panel's failure-retry console.
const (
	FaultNone       = "none"
	FaultRetryable  = "retryable"
	FaultAlwaysFail = "always_fail"
	FaultSlow       = "slow"
)

// Envelope is the uniform structured payload for every endpoint.
type Envelope struct {
	OK             bool            `json:"ok"`
	Version        int             `json:"version"`
	OpID           string          `json:"opId,omitempty"`
	RequestID      string          `json:"requestId,omitempty"`
	RequestVersion int64           `json:"requestVersion"`
	Kind           string          `json:"kind"`
	ServerTS       time.Time       `json:"serverTs"`
	ServedVersion  int64           `json:"servedVersion,omitempty"`
	Error          *ErrorBody      `json:"error,omitempty"`
	Payload        json.RawMessage `json:"payload,omitempty"`
}

// ErrorBody is the structured error payload. Retryable tells the panel whether
// the idempotent retry loop may re-drive the same request.
type ErrorBody struct {
	Code           string `json:"code"`
	Message        string `json:"message"`
	Retryable      bool   `json:"retryable"`
	CurrentVersion int64  `json:"currentVersion,omitempty"`
}

// OpRequest is the body of POST /api/ops/execute.
type OpRequest struct {
	// OpID optionally overrides the operation id used for cancellation and
	// polling. Defaults to RequestID so a retry reuses the same op identity.
	OpID string `json:"opId"`
	// RequestID is the idempotency key. Retries reuse it and never apply twice.
	RequestID string `json:"requestId"`
	// RequestVersion is the monotonic per-request version assigned by the
	// arbitration engine; it is echoed in the envelope and used for ordering.
	RequestVersion int64  `json:"requestVersion"`
	Target         string `json:"target"`
	// Kind is "read" or "write".
	Kind     string `json:"kind"`
	Priority string `json:"priority"`
	Content  string `json:"content"`
	// BaseVersion is the lock version the client arbitrated against. A
	// mismatch is rejected with CodeVersionConflict.
	BaseVersion int64  `json:"baseVersion"`
	TabID       string `json:"tabId"`
	// DelayMS optionally adds deterministic latency (used by tests/scripts).
	DelayMS int `json:"delayMs"`
}

// Record is a versioned target record in the service-side mirror.
type Record struct {
	Target      string    `json:"target"`
	Content     string    `json:"content"`
	LockVersion int64     `json:"lockVersion"`
	UpdatedAt   time.Time `json:"updatedAt"`
	LastWriteAt time.Time `json:"lastWriteAt"`
	WriterTab   string    `json:"writerTab"`
}

// FaultConfig describes injected failures/latency for one target. The special
// target key "*" holds the global default.
type FaultConfig struct {
	Mode       string `json:"mode"`
	FailFirstN int    `json:"failFirstN"`
	SlowMS     int    `json:"slowMs"`
}

// TargetView pairs a record with its active fault configuration.
type TargetView struct {
	Record
	Fault FaultConfig `json:"fault"`
}

// Op is the tracked lifecycle of one operation request.
type Op struct {
	ID             string             `json:"opId"`
	RequestID      string             `json:"requestId"`
	RequestVersion int64              `json:"requestVersion"`
	Target         string             `json:"target"`
	Kind           string             `json:"kind"`
	Priority       string             `json:"priority"`
	TabID          string             `json:"tabId"`
	Status         OpStatus           `json:"status"`
	Attempt        int                `json:"attempt"`
	CreatedAt      time.Time          `json:"createdAt"`
	UpdatedAt      time.Time          `json:"updatedAt"`
	StartedAt      *time.Time         `json:"startedAt,omitempty"`
	FinishedAt     *time.Time         `json:"finishedAt,omitempty"`
	Error          *ErrorBody         `json:"error,omitempty"`
	Result         *Record            `json:"result,omitempty"`
	ctx            context.Context    `json:"-"`
	cancel         context.CancelFunc `json:"-"`
}

// Identity is a panel tab's queue identity as seen by the local service.
type Identity struct {
	TabID      string    `json:"tabId"`
	State      string    `json:"state"` // active | released | stale
	LastSeenAt time.Time `json:"lastSeenAt"`
	StartedAt  time.Time `json:"startedAt"`
	Targets    []string  `json:"targets,omitempty"`
}

// FaultUpdate is the body of POST /api/faults.
type FaultUpdate struct {
	Target  string                 `json:"target"`
	Config  *FaultConfig           `json:"config"`
	Configs map[string]FaultConfig `json:"configs"`
}

// IdentityHeartbeat is the body of identity heartbeat/release calls.
type IdentityHeartbeat struct {
	TabID   string   `json:"tabId"`
	Targets []string `json:"targets"`
}

func mustJSON(v any) json.RawMessage {
	b, err := json.Marshal(v)
	if err != nil {
		return json.RawMessage(`null`)
	}
	return b
}

func nowEnvelope(kind string, req *OpRequest, ok bool) Envelope {
	e := Envelope{
		OK:       ok,
		Version:  ProtocolVersion,
		Kind:     kind,
		ServerTS: time.Now().UTC(),
	}
	if req != nil {
		e.OpID = req.OpID
		e.RequestID = req.RequestID
		e.RequestVersion = req.RequestVersion
		if e.OpID == "" {
			e.OpID = req.RequestID
		}
	}
	return e
}
