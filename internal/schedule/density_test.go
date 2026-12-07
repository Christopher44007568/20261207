package schedule

import (
	"encoding/json"
	"testing"
	"time"
)

func TestFixedFieldSetIsStable(t *testing.T) {
	events := FixtureEvents()
	if len(events) < 12 {
		t.Fatalf("expected a rich fixture, got %d events", len(events))
	}
	for _, ev := range events {
		raw, err := json.Marshal(ev)
		if err != nil {
			t.Fatal(err)
		}
		var keys map[string]any
		if err := json.Unmarshal(raw, &keys); err != nil {
			t.Fatal(err)
		}
		if len(keys) != len(FixedFields) {
			t.Fatalf("event %s has %d fields %v, want exactly %d", ev.ID, len(keys), keys, len(FixedFields))
		}
		for _, field := range FixedFields {
			if _, ok := keys[field]; !ok {
				t.Fatalf("event %s missing fixed field %q (keys=%v)", ev.ID, field, keys)
			}
		}
	}
}

func TestEventTimesAreRealInstants(t *testing.T) {
	for _, ev := range FixtureEvents() {
		if !ev.EndAt.After(ev.StartAt) {
			t.Fatalf("event %s has non-positive duration", ev.ID)
		}
		if ev.StartAt.Location() != fixtureZone {
			t.Fatalf("event %s zone = %v", ev.ID, ev.StartAt.Location())
		}
	}
}

func TestDensityGeometryScalesTimeWithoutChangingTimes(t *testing.T) {
	resources := FixtureResources()
	events := FixtureEvents()
	want := map[Density]float64{
		DensityCompact:  DensitySpecFor(DensityCompact).PxPerHour,
		DensityStandard: DensitySpecFor(DensityStandard).PxPerHour,
		DensityLoose:    DensitySpecFor(DensityLoose).PxPerHour,
	}
	var previousStart map[string]int64
	for _, density := range []Density{DensityCompact, DensityStandard, DensityLoose} {
		layout := BuildLayout(events, resources, density, Filters{})
		spec := DensitySpecFor(density)
		if layout.Density != density {
			t.Fatalf("density echo = %q", layout.Density)
		}
		byID := map[string]Block{}
		for _, b := range layout.Blocks {
			byID[b.EventID] = b
		}
		evt01 := mustEvent(t, events, "evt-01")
		block, ok := byID["evt-01"]
		if !ok {
			t.Fatal("evt-01 missing from layout")
		}
		hours := evt01.EndAt.Sub(evt01.StartAt).Hours()
		wantWidth := round2(hours * spec.PxPerHour)
		if !approx(block.Width, wantWidth, 0.05) {
			t.Fatalf("[%s] evt-01 width = %.2f, want %.2f (time-derived)", density, block.Width, wantWidth)
		}
		if !approx(block.Left, 0, 0.05) { // evt-01 starts exactly at the 08:00 window start
			t.Fatalf("[%s] evt-01 left = %.2f want 0", density, block.Left)
		}
		block02, ok02 := byID["evt-02"]
		if !ok02 {
			t.Fatal("evt-02 missing from layout")
		}
		if wantLeft02 := round2(spec.PxPerHour); !approx(block02.Left, wantLeft02, 0.05) { // 09:00 = 1h after 08:00
			t.Fatalf("[%s] evt-02 left = %.2f want %.2f", density, block02.Left, wantLeft02)
		}
		if block.StartMs != evt01.StartAt.UnixMilli() || block.EndMs != evt01.EndAt.UnixMilli() {
			t.Fatalf("[%s] block carried mutated times", density)
		}
		currentStart := map[string]int64{}
		for _, b := range layout.Blocks {
			currentStart[b.EventID] = b.StartMs
		}
		if previousStart != nil {
			for id, ms := range currentStart {
				if previousStart[id] != ms {
					t.Fatalf("density switch changed real start of %s: %d -> %d", id, previousStart[id], ms)
				}
			}
		}
		previousStart = currentStart
		if spec.PxPerHour != want[density] {
			t.Fatalf("preset scale mismatch for %s", density)
		}
	}
	compact := BuildLayout(events, resources, DensityCompact, Filters{})
	loose := BuildLayout(events, resources, DensityLoose, Filters{})
	if blockWidth(t, compact, "evt-12") >= blockWidth(t, loose, "evt-12") {
		t.Fatalf("loose scale should widen blocks: compact=%v loose=%v",
			blockWidth(t, compact, "evt-12"), blockWidth(t, loose, "evt-12"))
	}
}

func TestOverlapLanesUseStableIDs(t *testing.T) {
	layout := BuildLayout(FixtureEvents(), FixtureResources(), DensityStandard, Filters{})
	a := findBlock(t, layout, "evt-01")
	b := findBlock(t, layout, "evt-02")
	c := findBlock(t, layout, "evt-03")
	if a.LaneCount != 2 || b.LaneCount != 2 || c.LaneCount != 2 {
		t.Fatalf("studio overlap cluster lanes = %d/%d/%d want 2", a.LaneCount, b.LaneCount, c.LaneCount)
	}
	if a.Lane != 0 || b.Lane != 1 || c.Lane != 0 {
		t.Fatalf("stable lane assignment evt-01=%d evt-02=%d evt-03=%d want 0/1/0", a.Lane, b.Lane, c.Lane)
	}
	// Recomputing after a density switch yields the same stable lanes.
	compact := BuildLayout(FixtureEvents(), FixtureResources(), DensityCompact, Filters{})
	for _, id := range []string{"evt-01", "evt-02", "evt-03", "evt-04"} {
		standard := findBlock(t, layout, id)
		compactBlock := findBlock(t, compact, id)
		if standard.Lane != compactBlock.Lane || standard.LaneCount != compactBlock.LaneCount {
			t.Fatalf("%s lane changed across density: standard=%d/%d compact=%d/%d",
				id, standard.Lane, standard.LaneCount, compactBlock.Lane, compactBlock.LaneCount)
		}
	}
	// Deterministic repeated builds.
	again := BuildLayout(FixtureEvents(), FixtureResources(), DensityStandard, Filters{})
	if len(again.Blocks) != len(layout.Blocks) {
		t.Fatal("layout block count unstable")
	}
	for i := range layout.Blocks {
		if layout.Blocks[i] != again.Blocks[i] {
			t.Fatalf("block %d not deterministic: %+v vs %+v", i, layout.Blocks[i], again.Blocks[i])
		}
	}
}

func TestTouchingIntervalsDoNotOverlap(t *testing.T) {
	events := []Event{
		{ID: "touch-a", ResourceID: "r1", StartAt: at(9, 0), EndAt: at(10, 0)},
		{ID: "touch-b", ResourceID: "r1", StartAt: at(10, 0), EndAt: at(11, 0)},
	}
	layout := BuildLayout(events, []Resource{{ID: "r1", Name: "R1"}}, DensityStandard, Filters{})
	a := findBlock(t, layout, "touch-a")
	b := findBlock(t, layout, "touch-b")
	if a.Lane != 0 || b.Lane != 0 || a.LaneCount != 1 || b.LaneCount != 1 {
		t.Fatalf("touching events should share lane 0 with count 1: a=%+v b=%+v", a, b)
	}
}

func TestFiltersReduceEventsButKeepSelectionContract(t *testing.T) {
	events := FixtureEvents()
	shooting := FilterEvents(events, Filters{Category: "拍摄"})
	if len(shooting) != 5 {
		t.Fatalf("拍摄 category count = %d want 5", len(shooting))
	}
	room := FilterEvents(events, Filters{ResourceID: "res-meeting-1"})
	if len(room) != 4 {
		t.Fatalf("meeting room count = %d want 4", len(room))
	}
	query := FilterEvents(events, Filters{Query: "混音"})
	if len(query) != 1 || query[0].ID != "evt-12" {
		t.Fatalf("query 混音 = %+v", query)
	}
	layout := BuildLayout(events, FixtureResources(), DensityStandard, Filters{Category: "会议"})
	for _, b := range layout.Blocks {
		if b.ResourceID != "res-meeting-1" {
			t.Fatalf("filtered layout contains %s on %s", b.EventID, b.ResourceID)
		}
	}
}

func TestValidateDescriptorRequiresTriple(t *testing.T) {
	full := Descriptor(PrimarySource())
	if missing := ValidateDescriptor(full); len(missing) != 0 {
		t.Fatalf("full descriptor missing %v", missing)
	}
	cases := map[string]func(*StageDescriptor){
		"source":      func(d *StageDescriptor) { d.Source = Source{} },
		"version":     func(d *StageDescriptor) { d.Version = "" },
		"failureNode": func(d *StageDescriptor) { d.FailureNode = "" },
	}
	for name, mutate := range cases {
		desc := Descriptor(PrimarySource())
		mutate(&desc)
		missing := ValidateDescriptor(desc)
		if len(missing) != 1 || missing[0] != name {
			t.Fatalf("omitting %s reported missing=%v", name, missing)
		}
	}
}

func TestResponseEnvelopeHasFixedTopLevelFields(t *testing.T) {
	now := time.Date(2026, 12, 7, 10, 0, 0, 0, fixtureZone)
	resp := BuildGridResponse(DensityStandard, PrimarySource(), "density=standard", now)
	raw, _ := json.Marshal(resp)
	var keys map[string]any
	if err := json.Unmarshal(raw, &keys); err != nil {
		t.Fatal(err)
	}
	if len(keys) != len(ResponseFields) {
		t.Fatalf("envelope fields = %d (%v), want %d (%v)", len(keys), keys, len(ResponseFields), ResponseFields)
	}
	for _, field := range ResponseFields {
		if _, ok := keys[field]; !ok {
			t.Fatalf("envelope missing fixed field %q", field)
		}
	}
	if resp.Source.ID != PrimarySource().ID || resp.Version != Version || resp.FailureNode == "" {
		t.Fatal("stage identity triple not populated")
	}
}

func mustEvent(t *testing.T, events []Event, id string) Event {
	t.Helper()
	for _, ev := range events {
		if ev.ID == id {
			return ev
		}
	}
	t.Fatalf("event %s not found", id)
	return Event{}
}

func findBlock(t *testing.T, layout GridLayout, id string) Block {
	t.Helper()
	for _, b := range layout.Blocks {
		if b.EventID == id {
			return b
		}
	}
	t.Fatalf("block %s not found in layout", id)
	return Block{}
}

func blockWidth(t *testing.T, layout GridLayout, id string) float64 {
	t.Helper()
	return findBlock(t, layout, id).Width
}

func approx(got, want, tol float64) bool {
	d := got - want
	if d < 0 {
		d = -d
	}
	return d <= tol
}
