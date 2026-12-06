package store

import "time"

// State is the whole persisted state of the auditor.
type State struct {
	Batches       map[string]*Batch                   `json:"batches"`
	Windows       map[string]*Window                  `json:"windows"`
	Submissions   map[string][]*Submission            `json:"submissions"`
	Adjudications map[string]map[string]*Adjudication `json:"adjudications"`
	MergeDrafts   map[string]*MergeDraft              `json:"merge_drafts"`
	Idempotency   map[string]IdemRecord               `json:"idempotency"`
	Seq           int                                 `json:"seq"`
}

type Batch struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Records   []*Record `json:"records"`
	CreatedAt time.Time `json:"created_at"`
}

type Record struct {
	ID       string `json:"id"`
	BatchID  string `json:"batch_id"`
	Content  string `json:"content"`
	Category string `json:"category"` // ground-truth / source category hint
}

type Window struct {
	ID               string        `json:"id"`
	Name             string        `json:"name"`
	BatchID          string        `json:"batch_id"`
	Online           bool          `json:"online"`
	LastHeartbeatAt  time.Time     `json:"last_heartbeat_at"`
	LastConfirmedVer int           `json:"last_confirmed_version"`
	StaleNotices     []StaleNotice `json:"stale_notices"`
	CreatedAt        time.Time     `json:"created_at"`
}

type StaleNotice struct {
	RecordID     string    `json:"record_id"`
	Category     string    `json:"category"`
	Reason       string    `json:"reason"`
	NoticedAt    time.Time `json:"noticed_at"`
	MergeDraftID string    `json:"merge_draft_id"`
}

type Submission struct {
	WindowID        string            `json:"window_id"`
	BatchID         string            `json:"batch_id"`
	Version         int               `json:"version"`
	Seq             int               `json:"seq"`
	Classifications []*Classification `json:"classifications"`
	SubmittedAt     time.Time         `json:"submitted_at"`
}

type Classification struct {
	RecordID string `json:"record_id"`
	Category string `json:"category"`
	Evidence string `json:"evidence"`
}

type Adjudication struct {
	RecordID  string    `json:"record_id"`
	Action    string    `json:"action"` // accept | reject | restore
	Category  string    `json:"category,omitempty"`
	Source    string    `json:"source,omitempty"` // window id when accepting a choice
	Reason    string    `json:"reason,omitempty"`
	UpdatedAt time.Time `json:"updated_at"`
}

type MergeDraft struct {
	ID          string                 `json:"id"`
	BatchID     string                 `json:"batch_id"`
	Choices     map[string]MergeChoice `json:"choices"`
	Conflicts   []MergeConflict        `json:"conflicts"`
	Committed   bool                   `json:"committed"`
	Cancelled   bool                   `json:"cancelled"`
	WindowIDs   []string               `json:"window_ids"`
	MaxSubSeq   int                    `json:"max_sub_seq"`
	CreatedAt   time.Time              `json:"created_at"`
	CommittedAt *time.Time             `json:"committed_at,omitempty"`
	CancelledAt *time.Time             `json:"cancelled_at,omitempty"`
}

type MergeChoice struct {
	Category string   `json:"category"`
	Sources  []string `json:"sources"`
	Agreed   bool     `json:"agreed"`
}

type MergeConflict struct {
	RecordID string            `json:"record_id"`
	Choices  map[string]string `json:"choices"`
}

type IdemRecord struct {
	Status int       `json:"status"`
	Body   []byte    `json:"body"`
	At     time.Time `json:"at"`
}
