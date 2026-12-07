package marker

import (
	"time"

	"readingmarker/internal/document"
)

type Status string

const (
	StatusUnmarked Status = "unmarked"
	StatusRead     Status = "read"
	StatusSkipped  Status = "skipped"
	StatusReview   Status = "review"
)

func (s Status) Valid() bool {
	switch s {
	case StatusUnmarked, StatusRead, StatusSkipped, StatusReview:
		return true
	default:
		return false
	}
}

func (s Status) Label() string {
	switch s {
	case StatusRead:
		return "已读"
	case StatusSkipped:
		return "显式跳过"
	case StatusReview:
		return "待复核"
	default:
		return "未标记"
	}
}

type Source struct {
	Kind  string `json:"kind"`
	Ref   string `json:"ref,omitempty"`
	Label string `json:"label,omitempty"`
}

func ManualSource(ref, label string) Source {
	if ref == "" {
		ref = "manual"
	}
	if label == "" {
		label = "手工标记"
	}
	return Source{Kind: "manual", Ref: ref, Label: label}
}

type HistoryEvent struct {
	At     time.Time `json:"at"`
	From   Status    `json:"from"`
	To     Status    `json:"to"`
	Source Source    `json:"source"`
	Note   string    `json:"note,omitempty"`
}

type Mark struct {
	ParagraphID string         `json:"paragraphId"`
	Status      Status         `json:"status"`
	Source      Source         `json:"source"`
	UpdatedAt   time.Time      `json:"updatedAt"`
	Revision    int            `json:"revision"`
	Fingerprint string         `json:"fingerprint,omitempty"`
	Note        string         `json:"note,omitempty"`
	History     []HistoryEvent `json:"history"`
}

type Draft struct {
	Status    Status    `json:"status"`
	Note      string    `json:"note,omitempty"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type Session struct {
	ID              string           `json:"id"`
	CreatedAt       time.Time        `json:"createdAt"`
	UpdatedAt       time.Time        `json:"updatedAt"`
	Active          bool             `json:"active"`
	BaseRevision    int              `json:"baseRevision"`
	EditorParagraph string           `json:"editorParagraphId,omitempty"`
	Drafts          map[string]Draft `json:"drafts"`
}

type PendingCandidate struct {
	ParagraphID string `json:"paragraphId"`
	ChapterID   string `json:"chapterId"`
	Preview     string `json:"preview"`
}

type PendingItem struct {
	ID          string             `json:"id"`
	ParagraphID string             `json:"paragraphId"`
	Status      Status             `json:"status"`
	Source      Source             `json:"source"`
	Note        string             `json:"note,omitempty"`
	Preview     string             `json:"preview,omitempty"`
	Fingerprint string             `json:"fingerprint,omitempty"`
	Reason      string             `json:"reason"`
	Candidates  []PendingCandidate `json:"candidates,omitempty"`
	CreatedAt   time.Time          `json:"createdAt"`
	History     []HistoryEvent     `json:"history"`
}

type MergeChange struct {
	Status Status `json:"status"`
	Note   string `json:"note,omitempty"`
	Source Source `json:"source"`
}

type Conflict struct {
	ID          string      `json:"id"`
	SessionID   string      `json:"sessionId,omitempty"`
	ParagraphID string      `json:"paragraphId"`
	CreatedAt   time.Time   `json:"createdAt"`
	Base        *Mark       `json:"base,omitempty"`
	Editor      Draft       `json:"editor"`
	Incoming    MergeChange `json:"incoming"`
	Reason      string      `json:"reason"`
	Resolved    bool        `json:"resolved"`
	Resolution  string      `json:"resolution,omitempty"`
	ResolvedAt  *time.Time  `json:"resolvedAt,omitempty"`
}

type Checkpoint struct {
	ID        string         `json:"id"`
	Label     string         `json:"label"`
	CreatedAt time.Time      `json:"createdAt"`
	Revision  int            `json:"revision"`
	Marks     []Mark         `json:"marks"`
	Pending   []*PendingItem `json:"pending"`
}

type RollbackRecord struct {
	ID               string    `json:"id"`
	CheckpointID     string    `json:"checkpointId"`
	Label            string    `json:"label"`
	At               time.Time `json:"at"`
	RestoredRevision int       `json:"restoredRevision"`
}

type BranchTask struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Mode         string   `json:"mode,omitempty"`
	ParagraphIDs []string `json:"paragraphIds"`
	FailCode     string   `json:"failCode,omitempty"`
	FailMessage  string   `json:"failMessage,omitempty"`
}

type BranchItem struct {
	ParagraphID string `json:"paragraphId"`
	Status      Status `json:"status"`
	Note        string `json:"note,omitempty"`
}

type BranchResult struct {
	BranchID     string       `json:"branchId"`
	Name         string       `json:"name"`
	State        string       `json:"state"`
	Attempt      int          `json:"attempt"`
	StartedAt    time.Time    `json:"startedAt"`
	FinishedAt   time.Time    `json:"finishedAt"`
	Items        []BranchItem `json:"items,omitempty"`
	Applied      int          `json:"applied"`
	Skipped      int          `json:"skipped"`
	ErrorCode    string       `json:"errorCode,omitempty"`
	ErrorMessage string       `json:"errorMessage,omitempty"`
}

type Run struct {
	ID               string          `json:"id"`
	Kind             string          `json:"kind"`
	ParentID         string          `json:"parentId,omitempty"`
	CreatedAt        time.Time       `json:"createdAt"`
	BranchIDs        []string        `json:"branchIds"`
	RetriedBranchIDs []string        `json:"retriedBranchIds,omitempty"`
	Results          []*BranchResult `json:"results"`
	Differences      []Difference    `json:"differences,omitempty"`
}

type DifferenceValue struct {
	BranchID string `json:"branchId"`
	Status   Status `json:"status"`
}

type Difference struct {
	ParagraphID string            `json:"paragraphId"`
	ChapterID   string            `json:"chapterId,omitempty"`
	Preview     string            `json:"preview,omitempty"`
	Values      []DifferenceValue `json:"values"`
}

type Snapshot struct {
	Document    *document.Document `json:"document"`
	Revision    int                `json:"revision"`
	Marks       []*Mark            `json:"marks"`
	Pending     []*PendingItem     `json:"pending"`
	Checkpoints []*Checkpoint      `json:"checkpoints"`
	Rollbacks   []*RollbackRecord  `json:"rollbacks"`
	Runs        []*Run             `json:"runs"`
	Conflicts   []*Conflict        `json:"conflicts"`
}

type SummaryRow struct {
	ChapterID      string  `json:"chapterId"`
	Title          string  `json:"title"`
	Order          int     `json:"order"`
	Total          int     `json:"total"`
	Read           int     `json:"read"`
	Skipped        int     `json:"skipped"`
	Review         int     `json:"review"`
	Unmarked       int     `json:"unmarked"`
	Handled        int     `json:"handled"`
	ReadPercent    float64 `json:"readPercent"`
	HandledPercent float64 `json:"handledPercent"`
}

type OverallSummary struct {
	Total          int     `json:"total"`
	Read           int     `json:"read"`
	Skipped        int     `json:"skipped"`
	Review         int     `json:"review"`
	Unmarked       int     `json:"unmarked"`
	Handled        int     `json:"handled"`
	ReadPercent    float64 `json:"readPercent"`
	HandledPercent float64 `json:"handledPercent"`
	PendingCount   int     `json:"pendingCount"`
}
