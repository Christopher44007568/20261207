package guard

import (
	"sync"
	"time"
)

// Record is one entry in the guard's ordered log. Kind is "http" for a test
// endpoint call or "event" for a domain outcome (settlement, degradation,
// late-result isolation, task lifecycle). Seq is assigned in append order, so
// the log is always returned in call/occurrence order.
type Record struct {
	Seq      int64          `json:"seq"`
	Time     time.Time      `json:"time"`
	Kind     string         `json:"kind"`
	Action   string         `json:"action"`
	Method   string         `json:"method,omitempty"`
	Path     string         `json:"path,omitempty"`
	Status   int            `json:"status,omitempty"`
	OK       bool           `json:"ok"`
	Scenario string         `json:"scenario,omitempty"`
	Message  string         `json:"message,omitempty"`
	Data     map[string]any `json:"data,omitempty"`
}

// Recorder is a concurrency-safe append-only ordered record store.
type Recorder struct {
	mu      sync.Mutex
	nextSeq int64
	records []Record
}

// NewRecorder creates an empty recorder.
func NewRecorder() *Recorder {
	return &Recorder{nextSeq: 1}
}

// Add assigns the sequence number and timestamp and appends the record. It
// returns the stored copy.
func (r *Recorder) Add(record Record) Record {
	r.mu.Lock()
	defer r.mu.Unlock()
	record.Seq = r.nextSeq
	r.nextSeq++
	if record.Time.IsZero() {
		record.Time = time.Now()
	}
	r.records = append(r.records, record)
	return record
}

// Snapshot returns a copy of all records in append order.
func (r *Recorder) Snapshot() []Record {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]Record, len(r.records))
	copy(out, r.records)
	return out
}

// After returns records with Seq greater than after, optionally filtered by
// kind/action. Limit <= 0 means no limit.
func (r *Recorder) After(after int64, kind, action string, limit int) []Record {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []Record
	for _, record := range r.records {
		if record.Seq <= after {
			continue
		}
		if kind != "" && record.Kind != kind {
			continue
		}
		if action != "" && record.Action != action {
			continue
		}
		out = append(out, record)
		if limit > 0 && len(out) >= limit {
			break
		}
	}
	return out
}

// Len returns the number of records.
func (r *Recorder) Len() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.records)
}

// LastAction returns the most recent record with the given action, or nil.
func (r *Recorder) LastAction(action string) *Record {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := len(r.records) - 1; i >= 0; i-- {
		if r.records[i].Action == action {
			record := r.records[i]
			return &record
		}
	}
	return nil
}
