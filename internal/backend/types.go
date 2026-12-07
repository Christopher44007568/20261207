package backend

import (
	"context"

	"offlinequeue/internal/domain"
)

// Request is one identity-addressed replay call. OperationID is the
// idempotency key and must remain stable across refreshes and retries.
type Request struct {
	OperationID string               `json:"operationId"`
	GroupID     string               `json:"groupId,omitempty"`
	RecordID    string               `json:"recordId"`
	Kind        domain.OperationKind `json:"kind"`
	BaseVersion int64                `json:"baseVersion"`
	Fields      map[string]any       `json:"fields,omitempty"`
	Attempt     int                  `json:"attempt"`
	EntryID     string               `json:"entryId,omitempty"`
	StageID     string               `json:"stageId,omitempty"`
}

// RecordSnapshot is the current version observed by version comparison.
type RecordSnapshot struct {
	ID        string         `json:"id"`
	Version   int64          `json:"version"`
	Deleted   bool           `json:"deleted"`
	Data      map[string]any `json:"data,omitempty"`
	UpdatedAt string         `json:"updatedAt,omitempty"`
}

// Backend is the replay target. The production local default is the embedded
// Go mock server; tests and deployments may use the HTTP client.
type Backend interface {
	Apply(ctx context.Context, req Request) (*domain.Receipt, error)
	GetRecord(ctx context.Context, recordID string) (*RecordSnapshot, error)
}

// APIError carries stable failure classification for persisted failure reasons.
type APIError struct {
	Code           string `json:"code"`
	Message        string `json:"message"`
	HTTPStatus     int    `json:"httpStatus"`
	Retryable      bool   `json:"retryable"`
	Timeout        bool   `json:"timeout,omitempty"`
	CurrentVersion int64  `json:"currentVersion,omitempty"`
	RecordID       string `json:"recordId,omitempty"`
}

func (e *APIError) Error() string {
	if e == nil {
		return "backend error"
	}
	return e.Code + ": " + e.Message
}

func TimeoutError(message string) *APIError {
	return &APIError{Code: "mock_timeout", Message: message, HTTPStatus: 504, Retryable: true, Timeout: true}
}

func VersionConflict(current int64, recordID string) *APIError {
	return &APIError{
		Code:           "version_conflict",
		Message:        "record version does not match base version",
		HTTPStatus:     409,
		Retryable:      false,
		CurrentVersion: current,
		RecordID:       recordID,
	}
}
