package server

import (
	"context"
	"errors"
	"fmt"
	"time"
)

// Sample is the demo record returned for a business number.
type Sample struct {
	BusinessNo string   `json:"businessNo"`
	Name       string   `json:"name"`
	Category   string   `json:"category"`
	Options    []string `json:"options"`
	Count      int      `json:"count"`
}

var ErrNotFound = errors.New("sample not found for business number")

// sampleStore is an in-memory catalogue keyed by business number.
var sampleStore = map[string]Sample{
	"BIZ-1001": {
		BusinessNo: "BIZ-1001", Name: "渠道投放样例甲", Category: "marketing",
		Options: []string{"feed", "search", "display"}, Count: 3,
	},
	"BIZ-1002": {
		BusinessNo: "BIZ-1002", Name: "渠道投放样例乙", Category: "marketing",
		Options: []string{"feed", "video"}, Count: 2,
	},
	"BIZ-1003": {
		BusinessNo: "BIZ-1003", Name: "风控审核样例丙", Category: "risk",
		Options: []string{"manual", "auto"}, Count: 1,
	},
}

// LookupStage describes one step of a simulated lookup. Stages make the
// "failure location" observable when a task is canceled mid-flight.
type LookupStage struct {
	Name string
	Wait time.Duration
}

var defaultStages = []LookupStage{
	{"validate", 120 * time.Millisecond},
	{"query", 300 * time.Millisecond},
	{"hydrate", 180 * time.Millisecond},
}

// LookupSample walks the staged pipeline and returns the sample. It respects
// ctx cancellation, reporting the stage that was interrupted.
func LookupSample(ctx context.Context, businessNo string, stages []LookupStage) (Sample, string, error) {
	if stages == nil {
		stages = defaultStages
	}
	for _, stage := range stages {
		select {
		case <-ctx.Done():
			return Sample{}, stage.Name, ctx.Err()
		case <-time.After(stage.Wait):
		}
	}
	sample, ok := sampleStore[businessNo]
	if !ok {
		return Sample{}, "hydrate", fmt.Errorf("%w: %s", ErrNotFound, businessNo)
	}
	return sample, "", nil
}
