package pcvm

import (
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
)

//go:embed testdata/samples/*.json
var sampleFS embed.FS

// FilterField describes a filter exposed by a replay sample.
type FilterField struct {
	Key     string   `json:"key"`
	Label   string   `json:"label"`
	Type    string   `json:"type"` // enum | text
	Options []string `json:"options,omitempty"`
}

// SampleVersion is one immutable dataset revision of a business sample.
type SampleVersion struct {
	Version      int64    `json:"version"`
	At           string   `json:"at"`
	Note         string   `json:"note"`
	ChangedPages []int    `json:"changedPages,omitempty"`
	Records      []Record `json:"records"`
}

// SampleCheckpoint is a preset old checkpoint shipped with a sample.
type SampleCheckpoint struct {
	ID          string            `json:"id"`
	Name        string            `json:"name"`
	Note        string            `json:"note,omitempty"`
	Conditions  map[string]string `json:"conditions"`
	DataVersion int64             `json:"dataVersion,omitempty"`
}

// Sample is a business-keyed replay scenario.
type Sample struct {
	BizID           string             `json:"bizId"`
	Title           string             `json:"title"`
	Description     string             `json:"description"`
	DefaultPageSize int                `json:"defaultPageSize"`
	CurrentVersion  int64              `json:"currentVersion"`
	Filters         []FilterField      `json:"filters"`
	Versions        []SampleVersion    `json:"versions"`
	BatchRecords    []VersionRecord    `json:"batchRecords"`
	Checkpoints     []SampleCheckpoint `json:"checkpoints"`
}

// SampleSummary is the listing representation of a sample.
type SampleSummary struct {
	BizID           string        `json:"bizId"`
	Title           string        `json:"title"`
	Description     string        `json:"description"`
	DefaultPageSize int           `json:"defaultPageSize"`
	CurrentVersion  int64         `json:"currentVersion"`
	Filters         []FilterField `json:"filters"`
	Versions        []VersionMeta `json:"versions"`
}

// VersionMeta describes one sample version without its records.
type VersionMeta struct {
	Version      int64  `json:"version"`
	At           string `json:"at"`
	Note         string `json:"note"`
	RecordCount  int    `json:"recordCount"`
	ChangedPages []int  `json:"changedPages,omitempty"`
}

// FetchRequest is the source-facing page query.
type FetchRequest struct {
	BizID       BizID
	Filter      Filter
	Page        int
	PageSize    int
	DataVersion int64 // 0 means the sample's current version
}

// Source serves versioned, filtered, paginated page data.
type Source interface {
	Fetch(ctx context.Context, req FetchRequest) (*PageData, error)
}

// SampleSource serves deterministic pages from embedded/loaded samples.
type SampleSource struct {
	samples map[BizID]*Sample
}

// NewSampleSource builds a source from in-memory samples.
func NewSampleSource(samples ...*Sample) *SampleSource {
	src := &SampleSource{samples: make(map[BizID]*Sample, len(samples))}
	for _, sample := range samples {
		src.samples[BizID(sample.BizID)] = sample
	}
	return src
}

// LoadEmbeddedSampleSource loads every JSON fixture under
// testdata/samples and builds a source keyed by bizId.
func LoadEmbeddedSampleSource() (*SampleSource, error) {
	entries, err := sampleFS.ReadDir("testdata/samples")
	if err != nil {
		return nil, fmt.Errorf("read sample fixtures: %w", err)
	}
	src := NewSampleSource()
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		raw, err := sampleFS.ReadFile("testdata/samples/" + entry.Name())
		if err != nil {
			return nil, fmt.Errorf("read %s: %w", entry.Name(), err)
		}
		var sample Sample
		if err := json.Unmarshal(raw, &sample); err != nil {
			return nil, fmt.Errorf("parse %s: %w", entry.Name(), err)
		}
		if sample.BizID == "" {
			return nil, fmt.Errorf("sample %s missing bizId", entry.Name())
		}
		src.samples[BizID(sample.BizID)] = &sample
	}
	if len(src.samples) == 0 {
		return nil, fmt.Errorf("no sample fixtures found")
	}
	return src, nil
}

// Sample returns the full scenario for a business.
func (s *SampleSource) Sample(biz BizID) (*Sample, error) {
	sample, ok := s.samples[biz]
	if !ok {
		return nil, &pcvmError{msg: fmt.Sprintf("unknown business id %q", string(biz))}
	}
	return sample, nil
}

// List returns summaries of all samples sorted by biz id.
func (s *SampleSource) List() []SampleSummary {
	out := make([]SampleSummary, 0, len(s.samples))
	for _, sample := range s.samples {
		metas := make([]VersionMeta, 0, len(sample.Versions))
		for _, v := range sample.Versions {
			metas = append(metas, VersionMeta{
				Version:      v.Version,
				At:           v.At,
				Note:         v.Note,
				RecordCount:  len(v.Records),
				ChangedPages: append([]int(nil), v.ChangedPages...),
			})
		}
		out = append(out, SampleSummary{
			BizID:           sample.BizID,
			Title:           sample.Title,
			Description:     sample.Description,
			DefaultPageSize: sample.DefaultPageSize,
			CurrentVersion:  sample.CurrentVersion,
			Filters:         append([]FilterField(nil), sample.Filters...),
			Versions:        metas,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].BizID < out[j].BizID })
	return out
}

// AllSamples returns all loaded samples sorted by biz id.
func (s *SampleSource) AllSamples() []*Sample {
	out := make([]*Sample, 0, len(s.samples))
	for _, sample := range s.samples {
		out = append(out, sample)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].BizID < out[j].BizID })
	return out
}

// Fetch implements Source with deterministic filtering and pagination.
func (s *SampleSource) Fetch(_ context.Context, req FetchRequest) (*PageData, error) {
	sample, err := s.Sample(req.BizID)
	if err != nil {
		return nil, err
	}
	version := req.DataVersion
	if version == 0 {
		version = sample.CurrentVersion
	}
	var set *SampleVersion
	for i := range sample.Versions {
		if sample.Versions[i].Version == version {
			set = &sample.Versions[i]
			break
		}
	}
	if set == nil {
		return nil, &pcvmError{msg: fmt.Sprintf("biz %q has no data version %d", string(req.BizID), version)}
	}

	filtered := make([]Record, 0, len(set.Records))
	for _, record := range set.Records {
		if sampleMatchesFilter(record, req.Filter) {
			filtered = append(filtered, record)
		}
	}
	sort.SliceStable(filtered, func(i, j int) bool { return filtered[i].ID < filtered[j].ID })

	page := req.Page
	pageSize := req.PageSize
	if page < 1 {
		page = 1
	}
	if pageSize <= 0 {
		pageSize = sample.DefaultPageSize
	}
	start := (page - 1) * pageSize
	if start > len(filtered) {
		start = len(filtered)
	}
	end := start + pageSize
	if end > len(filtered) {
		end = len(filtered)
	}
	pageRecords := make([]Record, 0, end-start)
	for _, record := range filtered[start:end] {
		pageRecords = append(pageRecords, cloneRecord(record))
	}
	return &PageData{
		BizID:       sample.BizID,
		FilterKey:   req.Filter.Key(),
		Page:        page,
		PageSize:    pageSize,
		Total:       len(filtered),
		DataVersion: set.Version,
		Records:     pageRecords,
	}, nil
}

func sampleMatchesFilter(record Record, filter Filter) bool {
	for key, want := range filter.Conditions {
		if key == "keyword" {
			if !keywordMatches(record, want) {
				return false
			}
			continue
		}
		got, ok := record.Fields[key]
		if !ok || fmt.Sprint(got) != want {
			return false
		}
	}
	return true
}

func keywordMatches(record Record, keyword string) bool {
	kw := strings.ToLower(strings.TrimSpace(keyword))
	if kw == "" {
		return true
	}
	if strings.Contains(strings.ToLower(record.ID), kw) {
		return true
	}
	for _, value := range record.Fields {
		if strings.Contains(strings.ToLower(fmt.Sprint(value)), kw) {
			return true
		}
	}
	return false
}

func cloneRecord(in Record) Record {
	out := in
	if in.Fields != nil {
		out.Fields = make(map[string]any, len(in.Fields))
		for k, v := range in.Fields {
			out.Fields[k] = v
		}
	}
	return out
}
