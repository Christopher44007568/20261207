package offlinepack

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"time"
)

const (
	KindDocument    = "document"
	KindAttachment  = "attachment"
	KindInstruction = "instruction"
)

const (
	ItemPending   = "pending"
	ItemReady     = "ready"
	ItemFailed    = "failed"
	ItemBlocked   = "blocked"
	ItemCompleted = "completed"
)

const (
	VersionActive     = "active"
	VersionSuperseded = "superseded"
	VersionExpired    = "expired"
	VersionArchived   = "archived"
)

const (
	BuildRunning   = "running"
	BuildProcessed = "processed"
	BuildPartial   = "partial"
	BuildFinalized = "finalized"
	BuildCanceled  = "canceled"
	BuildFailed    = "failed"
)

const (
	RecordManual          = "manual"
	RecordQueue           = "queue"
	RecordExport          = "export"
	RecordMaterialReplace = "material_replaced"
	RecordExpireArchive   = "expired_archive"
)

// Reference is an immutable pointer to one exact material version. Queue
// ordering never rewrites these fields.
type Reference struct {
	MaterialID string `json:"materialId"`
	Version    int    `json:"version"`
	Role       string `json:"role,omitempty"`
	Required   bool   `json:"required"`
}

func (r Reference) Key() string {
	return ReferenceKey(r.MaterialID, r.Version)
}

func ReferenceKey(materialID string, version int) string {
	return materialID + "@v" + itoa(version)
}

func itoa(v int) string {
	if v == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	for v > 0 {
		i--
		b[i] = byte('0' + v%10)
		v /= 10
	}
	return string(b[i:])
}

// Material is the stable logical identity of a document or attachment.
type Material struct {
	ID             string            `json:"id"`
	Kind           string            `json:"kind"`
	Title          string            `json:"title"`
	CurrentVersion int               `json:"currentVersion"`
	Confirmed      bool              `json:"confirmed"`
	Metadata       map[string]string `json:"metadata,omitempty"`
	CreatedAt      time.Time         `json:"createdAt"`
	UpdatedAt      time.Time         `json:"updatedAt"`
}

// MaterialVersion is an immutable content snapshot. Files are addressed by
// material ID and version and are never overwritten by replacement.
type MaterialVersion struct {
	MaterialID   string     `json:"materialId"`
	Version      int        `json:"version"`
	Title        string     `json:"title"`
	Kind         string     `json:"kind"`
	Path         string     `json:"path"`
	SHA256       string     `json:"sha256"`
	Size         int64      `json:"size"`
	MIMEType     string     `json:"mimeType"`
	Confirmed    bool       `json:"confirmed"`
	State        string     `json:"state"`
	ExpiresAt    *time.Time `json:"expiresAt,omitempty"`
	ArchivedPath string     `json:"archivedPath,omitempty"`
	CreatedAt    time.Time  `json:"createdAt"`
}

type Instruction struct {
	ID         string            `json:"id"`
	ApprovalNo string            `json:"approvalNo"`
	Title      string            `json:"title"`
	BodyPath   string            `json:"bodyPath"`
	References []Reference       `json:"references"`
	Confirmed  bool              `json:"confirmed"`
	Metadata   map[string]string `json:"metadata,omitempty"`
	CreatedAt  time.Time         `json:"createdAt"`
	UpdatedAt  time.Time         `json:"updatedAt"`
}

type QueueItem struct {
	ID                string    `json:"id"`
	InstructionID     string    `json:"instructionId"`
	Status            string    `json:"status"`
	Attempts          int       `json:"attempts"`
	LastError         string    `json:"lastError,omitempty"`
	LastValidationID  string    `json:"lastValidationId,omitempty"`
	LastBuildID       string    `json:"lastBuildId,omitempty"`
	IncludedInBuildID string    `json:"includedInBuildId,omitempty"`
	UpdatedAt         time.Time `json:"updatedAt"`
}

type Queue struct {
	ID        string                `json:"id"`
	Name      string                `json:"name"`
	Order     []string              `json:"order"`
	Items     map[string]*QueueItem `json:"items"`
	CreatedAt time.Time             `json:"createdAt"`
	UpdatedAt time.Time             `json:"updatedAt"`
}

type CheckResult struct {
	Code    string `json:"code"`
	OK      bool   `json:"ok"`
	Message string `json:"message"`
	RefKey  string `json:"refKey,omitempty"`
}

type ValidationRecord struct {
	ID            string        `json:"id"`
	At            time.Time     `json:"at"`
	Reason        string        `json:"reason"`
	InstructionID string        `json:"instructionId,omitempty"`
	MaterialID    string        `json:"materialId,omitempty"`
	Version       int           `json:"version,omitempty"`
	BuildID       string        `json:"buildId,omitempty"`
	OK            bool          `json:"ok"`
	Checks        []CheckResult `json:"checks"`
	Message       string        `json:"message,omitempty"`
}

type HistoryEntry struct {
	ID           string     `json:"id"`
	MaterialID   string     `json:"materialId"`
	Version      int        `json:"version"`
	OriginalPath string     `json:"originalPath"`
	ArchivedPath string     `json:"archivedPath"`
	SHA256       string     `json:"sha256"`
	Size         int64      `json:"size"`
	Reason       string     `json:"reason"`
	ExpiresAt    *time.Time `json:"expiresAt,omitempty"`
	ArchivedAt   time.Time  `json:"archivedAt"`
}

type ManifestReference struct {
	Key         string   `json:"key"`
	MaterialID  string   `json:"materialId"`
	Version     int      `json:"version"`
	PackagePath string   `json:"packagePath"`
	SHA256      string   `json:"sha256"`
	Size        int64    `json:"size"`
	MIMEType    string   `json:"mimeType"`
	UsedBy      []string `json:"usedBy"`
}

type ManifestItem struct {
	QueueItemID     string         `json:"queueItemId"`
	InstructionID   string         `json:"instructionId"`
	ApprovalNo      string         `json:"approvalNo"`
	Position        int            `json:"position"`
	InstructionPath string         `json:"instructionPath"`
	References      []ReferenceUse `json:"references"`
}

type ReferenceUse struct {
	Reference
	PackagePath string `json:"packagePath"`
}

type Manifest struct {
	Format      string              `json:"format"`
	Version     int                 `json:"version"`
	QueueID     string              `json:"queueId"`
	BuildID     string              `json:"buildId"`
	GeneratedAt time.Time           `json:"generatedAt"`
	Order       []string            `json:"order"`
	Items       []ManifestItem      `json:"items"`
	References  []ManifestReference `json:"references"`
}

type Build struct {
	ID             string                        `json:"id"`
	Status         string                        `json:"status"`
	Order          []string                      `json:"order"`
	StagingRel     string                        `json:"stagingRel"`
	Processed      []string                      `json:"processed"`
	Failed         map[string]string             `json:"failed"`
	Skipped        map[string]string             `json:"skipped"`
	References     map[string]*ManifestReference `json:"references"`
	Manifest       *Manifest                     `json:"manifest,omitempty"`
	ArtifactRel    string                        `json:"artifactRel,omitempty"`
	ArtifactSHA256 string                        `json:"artifactSha256,omitempty"`
	Reused         bool                          `json:"reused"`
	CreatedAt      time.Time                     `json:"createdAt"`
	UpdatedAt      time.Time                     `json:"updatedAt"`
	CanceledAt     *time.Time                    `json:"canceledAt,omitempty"`
	FinalizedAt    *time.Time                    `json:"finalizedAt,omitempty"`
}

type State struct {
	SchemaVersion int                          `json:"schemaVersion"`
	Queue         Queue                        `json:"queue"`
	Materials     map[string]*Material         `json:"materials"`
	Versions      map[string][]MaterialVersion `json:"versions"`
	Instructions  map[string]*Instruction      `json:"instructions"`
	Records       []ValidationRecord           `json:"records"`
	History       []HistoryEntry               `json:"history"`
	Builds        map[string]*Build            `json:"builds"`
	UpdatedAt     time.Time                    `json:"updatedAt"`
}

func hashBytes(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func safeName(value string) string {
	value = strings.TrimSpace(value)
	var b strings.Builder
	for _, r := range value {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == '-' || r == '_' || r == '.':
			b.WriteRune(r)
		default:
			b.WriteByte('-')
		}
	}
	out := strings.Trim(b.String(), "-.")
	if out == "" {
		return "item"
	}
	if len(out) > 80 {
		out = out[:80]
	}
	return out
}

func shortHash(sum string) string {
	if len(sum) >= 12 {
		return sum[:12]
	}
	return sum
}
