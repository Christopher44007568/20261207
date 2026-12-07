package pcvm

import (
	"fmt"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

// VersionRecord is one pagination-cache-version record processed in a batch.
type VersionRecord struct {
	ID          string         `json:"id"`
	BizID       string         `json:"bizId,omitempty"`
	Page        int            `json:"page,omitempty"`
	DataVersion int64          `json:"dataVersion,omitempty"`
	Checksum    string         `json:"checksum,omitempty"`
	Payload     map[string]any `json:"payload,omitempty"`
}

// BatchItem pairs a version record with its confirmation state.
type BatchItem struct {
	Record      VersionRecord `json:"record"`
	Status      string        `json:"status"`
	ReceiptID   string        `json:"receiptId,omitempty"`
	ConfirmedAt *time.Time    `json:"confirmedAt,omitempty"`
}

// Batch is a group of pagination-cache-version records submitted together.
// The batch stays pending until a commit receipt is delivered.
type Batch struct {
	ID          string       `json:"id"`
	BizID       BizID        `json:"bizId"`
	CreatedAt   time.Time    `json:"createdAt"`
	Status      string       `json:"status"`
	Items       []*BatchItem `json:"items"`
	ReceiptID   string       `json:"receiptId,omitempty"`
	ConfirmedAt *time.Time   `json:"confirmedAt,omitempty"`
}

// ConfirmedCount returns how many items have received confirmation.
func (b *Batch) ConfirmedCount() int {
	n := 0
	for _, item := range b.Items {
		if item.Status == BatchConfirmed {
			n++
		}
	}
	return n
}

// PendingCount returns how many items are still unconfirmed.
func (b *Batch) PendingCount() int {
	return len(b.Items) - b.ConfirmedCount()
}

// BatchManager stores batches and applies commit receipts.
type BatchManager struct {
	mu      sync.RWMutex
	batches map[string]*Batch
	seq     atomic.Uint64
	clock   Clock
}

// NewBatchManager creates a batch manager.
func NewBatchManager(clock Clock) *BatchManager {
	if clock == nil {
		clock = SystemClock{}
	}
	return &BatchManager{batches: make(map[string]*Batch), clock: clock}
}

// StartBatch creates a pending batch. Until DeliverReceipt succeeds every
// item remains unconfirmed and the batch status is "pending".
func (m *BatchManager) StartBatch(biz BizID, records []VersionRecord) *Batch {
	now := m.clock.Now()
	id := fmt.Sprintf("batch-%d-%d", now.UnixNano(), m.seq.Add(1))
	batch := &Batch{
		ID:        id,
		BizID:     biz,
		CreatedAt: now,
		Status:    BatchPending,
		Items:     make([]*BatchItem, 0, len(records)),
	}
	for _, record := range records {
		if record.BizID == "" {
			record.BizID = string(biz)
		}
		batch.Items = append(batch.Items, &BatchItem{
			Record: record,
			Status: BatchPending,
		})
	}
	m.mu.Lock()
	m.batches[id] = batch
	m.mu.Unlock()
	return cloneBatch(batch)
}

// DeliverReceipt attaches a commit receipt and marks the whole batch
// confirmed. Delivering the same receipt again is idempotent.
func (m *BatchManager) DeliverReceipt(batchID, receiptID string) (*Batch, error) {
	if receiptID == "" {
		return nil, ErrEmptyReceipt
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	batch, ok := m.batches[batchID]
	if !ok {
		return nil, ErrBatchNotFound
	}
	if batch.Status == BatchConfirmed {
		if batch.ReceiptID != receiptID {
			return nil, ErrReceiptMismatch
		}
		return cloneBatch(batch), nil
	}
	now := m.clock.Now()
	batch.Status = BatchConfirmed
	batch.ReceiptID = receiptID
	ts := now
	batch.ConfirmedAt = &ts
	for _, item := range batch.Items {
		item.Status = BatchConfirmed
		item.ReceiptID = receiptID
		item.ConfirmedAt = &ts
	}
	return cloneBatch(batch), nil
}

// Get returns a copy of a batch, or ErrBatchNotFound.
func (m *BatchManager) Get(id string) (*Batch, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	batch, ok := m.batches[id]
	if !ok {
		return nil, ErrBatchNotFound
	}
	return cloneBatch(batch), nil
}

// List returns batches, optionally filtered by business, newest first.
func (m *BatchManager) List(biz BizID) []*Batch {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]*Batch, 0, len(m.batches))
	for _, batch := range m.batches {
		if biz != "" && batch.BizID != biz {
			continue
		}
		out = append(out, cloneBatch(batch))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out
}

// UnconfirmedRecords returns version records that have no commit receipt
// yet. The pagination-cache-version UI must not treat these as confirmed.
func (m *BatchManager) UnconfirmedRecords(biz BizID) []VersionRecord {
	m.mu.RLock()
	defer m.mu.RUnlock()
	var out []VersionRecord
	for _, batch := range m.batches {
		if biz != "" && batch.BizID != biz {
			continue
		}
		for _, item := range batch.Items {
			if item.Status != BatchConfirmed {
				out = append(out, item.Record)
			}
		}
	}
	return out
}

func cloneBatch(in *Batch) *Batch {
	if in == nil {
		return nil
	}
	out := *in
	out.Items = make([]*BatchItem, len(in.Items))
	for i, item := range in.Items {
		ci := *item
		if item.ConfirmedAt != nil {
			ts := *item.ConfirmedAt
			ci.ConfirmedAt = &ts
		}
		if item.Record.Payload != nil {
			ci.Record.Payload = make(map[string]any, len(item.Record.Payload))
			for k, v := range item.Record.Payload {
				ci.Record.Payload[k] = v
			}
		}
		out.Items[i] = &ci
	}
	if in.ConfirmedAt != nil {
		ts := *in.ConfirmedAt
		out.ConfirmedAt = &ts
	}
	return &out
}

// Domain errors.
var (
	ErrBatchNotFound   = &pcvmError{msg: "batch not found"}
	ErrEmptyReceipt    = &pcvmError{msg: "receipt id must not be empty"}
	ErrReceiptMismatch = &pcvmError{msg: "batch already confirmed with a different receipt"}
)

type pcvmError struct{ msg string }

func (e *pcvmError) Error() string { return e.msg }
