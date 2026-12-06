package merge

// Record is a single search result item identified by a stable ID.
type Record struct {
	ID      string `json:"id"`
	Source  string `json:"source"`
	Payload string `json:"payload"`
	Seq     int64  `json:"seq"`
}

// BatchStatus describes whether a pagination batch succeeded.
type BatchStatus string

const (
	StatusOK    BatchStatus = "ok"
	StatusError BatchStatus = "error"
)

// Batch is one pagination page of incremental search results.
type Batch struct {
	BatchID      string      `json:"batch_id"`
	QueryID      string      `json:"query_id"`
	QueryVersion int         `json:"query_version"`
	Page         int         `json:"page"`
	Status       BatchStatus `json:"status"`
	Records      []Record    `json:"records"`
}

// Anchor is the single scroll anchor kept per query.
type Anchor struct {
	QueryID  string `json:"query_id"`
	RecordID string `json:"record_id"`
	Offset   int    `json:"offset"`
}

// QuarantinedBatch is a batch rejected because it belongs to an old
// query or an old query version.
type QuarantinedBatch struct {
	Batch  Batch  `json:"batch"`
	Reason string `json:"reason"`
}

// CompareItem is the side-by-side outcome for one record processed in
// two places that disagree.
type CompareItem struct {
	RecordID     string `json:"record_id"`
	Consistent   bool   `json:"consistent"`
	MergedReason string `json:"merged_reason"`
	SourceReason string `json:"source_reason"`
}
