package service

import (
	"errors"
	"time"

	"github.com/local/multitab-audit/internal/store"
)

var (
	ErrNotFound   = errors.New("not found")
	ErrConflict   = errors.New("conflict")
	ErrValidation = errors.New("validation failed")
	ErrMergeStale = errors.New("merge draft is stale")
)

type CreateBatchInput struct {
	Name    string        `json:"name"`
	Records []RecordInput `json:"records"`
}

type RecordInput struct {
	ID       string `json:"id"`
	Content  string `json:"content"`
	Category string `json:"category"`
}

type RegisterWindowInput struct {
	BatchID string `json:"batch_id"`
	Name    string `json:"name"`
}

type SubmissionInput struct {
	Classifications []store.Classification `json:"classifications"`
}

type AdjudicateInput struct {
	RecordID string `json:"record_id"`
	Action   string `json:"action"`
	Category string `json:"category"`
	Source   string `json:"source"`
	Reason   string `json:"reason"`
}

type CreateMergeInput struct {
	WindowIDs []string `json:"window_ids"`
}

type ChoiceView struct {
	WindowID string `json:"window_id"`
	Window   string `json:"window"`
	Category string `json:"category"`
	Evidence string `json:"evidence"`
	Version  int    `json:"version"`
	Online   bool   `json:"online"`
}

type AdjudicationView struct {
	Action    string    `json:"action"`
	Category  string    `json:"category,omitempty"`
	Source    string    `json:"source,omitempty"`
	Reason    string    `json:"reason,omitempty"`
	UpdatedAt time.Time `json:"updated_at"`
}

type AuditItem struct {
	RecordID     string            `json:"record_id"`
	Content      string            `json:"content"`
	BaseCategory string            `json:"base_category"`
	Choices      []ChoiceView      `json:"choices"`
	Disagreement bool              `json:"disagreement"`
	Adjudication *AdjudicationView `json:"adjudication,omitempty"`
	Pending      bool              `json:"pending"`
	MergeStatus  string            `json:"merge_status"` // none | draft | committed | stale
}

type WindowStatus struct {
	ID                  string              `json:"id"`
	Name                string              `json:"name"`
	Online              bool                `json:"online"`
	LastHeartbeatAt     time.Time           `json:"last_heartbeat_at"`
	LastConfirmedVer    int                 `json:"last_confirmed_version"`
	CurrentVersion      int                 `json:"current_version"`
	ClassifiedRecordIDs []string            `json:"classified_record_ids"`
	StaleNotices        []store.StaleNotice `json:"stale_notices"`
}

type ReconnectReport struct {
	Window           WindowStatus        `json:"window"`
	NewRecords       []store.Record      `json:"new_records"`
	PendingRecordIDs []string            `json:"pending_record_ids"`
	StaleNotices     []store.StaleNotice `json:"stale_notices"`
}
