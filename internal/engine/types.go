package engine

import (
	"errors"

	"github.com/local/record-threeway-merge/internal/store"
)

// Sentinel errors map to explicit HTTP statuses in the API layer.
var (
	ErrNotFound         = errors.New("not found")
	ErrValidation       = errors.New("validation failed")
	ErrConflict         = errors.New("conflict")
	ErrVersionMismatch  = errors.New("record version mismatch")
	ErrSessionStale     = errors.New("merge session is stale")
	ErrSessionClosed    = errors.New("merge session is closed")
	ErrFieldNotWritable = errors.New("field is not user-selectable")
	ErrUnresolved       = errors.New("unresolved conflicts remain")
)

// Field status values reported to clients. They describe the result of the
// three-way comparison against the common base version.
const (
	StatusUnchanged  = "unchanged"
	StatusLocalOnly  = "local_only"
	StatusRemoteOnly = "remote_only"
	StatusConflict   = "conflict"
	StatusIdentical  = "identical_change"
	StatusDerived    = "derived"
	StatusResolved   = "resolved"
)

// Session lifecycle statuses.
const (
	SessionOpen       = "open"
	SessionResolved   = "resolved"
	SessionCommitted  = "committed"
	SessionCanceled   = "canceled"
	SessionStale      = "stale"
	SessionSuperseded = "superseded"
)

// Selectable sides for a user's field-level choice.
const (
	SideLocal  = "local"
	SideRemote = "remote"
)

// fieldState is the engine's working copy of one field inside a session.
type fieldState struct {
	Name   string
	Kind   store.FieldKind
	Base   any
	Local  any
	Remote any
	Merged any
	Status string
	Choice string
}

// snapshot captures every field choice so an undo restores both the prior
// three-way values and the prior selection set.
type snapshot struct {
	Fields []fieldState
}

// Session is the non-persisted three-way merge working state. It is bound to
// exactly one object/record and one base version.
type Session struct {
	ID            string
	ObjectID      string
	RecordID      string
	BaseVersion   int
	RemoteLabel   string
	Status        string
	Fields        []*fieldState
	UndoStack     []snapshot
	FailureReason string
}

// Public DTOs -------------------------------------------------------------

type FieldView struct {
	Name       string          `json:"name"`
	Kind       store.FieldKind `json:"kind"`
	Status     string          `json:"status"`
	Base       any             `json:"base"`
	Local      any             `json:"local"`
	Remote     any             `json:"remote"`
	Merged     any             `json:"merged"`
	Choice     string          `json:"choice,omitempty"`
	Selectable bool            `json:"selectable"`
}

type SessionView struct {
	ID          string      `json:"id"`
	ObjectID    string      `json:"object_id"`
	RecordID    string      `json:"record_id"`
	BaseVersion int         `json:"base_version"`
	RemoteLabel string      `json:"remote_label"`
	Status      string      `json:"status"`
	Fields      []FieldView `json:"fields"`
	CanUndo     bool        `json:"can_undo"`
	Conflicts   int         `json:"conflicts"`
}

type StartMergeInput struct {
	ObjectID    string              `json:"object_id"`
	RecordID    string              `json:"record_id"`
	RemoteLabel string              `json:"remote_label"`
	Local       []store.RecordField `json:"local"`
	Remote      []store.RecordField `json:"remote"`
}

type RetryMergeInput struct {
	RemoteLabel string              `json:"remote_label"`
	Local       []store.RecordField `json:"local"`
	Remote      []store.RecordField `json:"remote"`
}

type FieldChoiceInput struct {
	FieldName string `json:"field_name"`
	Side      string `json:"side"`
}

type SaveRecordInput struct {
	ObjectID        string              `json:"object_id"`
	RecordID        string              `json:"record_id"`
	ExpectedVersion int                 `json:"expected_version"`
	Fields          []store.RecordField `json:"fields"`
}
