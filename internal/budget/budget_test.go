package budget

import (
	"math"
	"testing"
)

func TestBudgetBoundarySamples(t *testing.T) {
	for _, tc := range BoundarySamples().BudgetCases {
		t.Run(tc.Name, func(t *testing.T) {
			got := Evaluate(tc.Req)
			if got.Status != tc.Want.Status {
				t.Fatalf("status = %q, want %q", got.Status, tc.Want.Status)
			}
			assertFloat(t, "used", got.Used, tc.Want.Used)
			assertFloat(t, "remaining", got.Remaining, tc.Want.Remaining)
			assertFloat(t, "overBy", got.OverBy, tc.Want.OverBy)
		})
	}
}

func TestEvaluateNeverReusesStaleSet(t *testing.T) {
	// A fresh evaluate call with an empty current set must start from zero,
	// regardless of whatever the previous visible set contained.
	old := EvaluateRequest{Budget: 3, Paragraphs: []ParagraphUsage{
		{ParagraphID: "p1", Ratio: 1}, {ParagraphID: "p2", Ratio: 1},
	}}
	if got := Evaluate(old); got.Used != 2 {
		t.Fatalf("sanity check failed: used=%v", got.Used)
	}
	current := EvaluateRequest{Budget: 3, Paragraphs: nil}
	if got := Evaluate(current); got.Used != 0 || got.Status != StatusOK {
		t.Fatalf("empty current set must reset the budget, got %+v", got)
	}
}

func assertFloat(t *testing.T, field string, got, want float64) {
	t.Helper()
	if math.Abs(got-want) > 1e-9 {
		t.Fatalf("%s = %v, want %v", field, got, want)
	}
}
