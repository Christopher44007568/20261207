package schedule

import (
	"math"
	"sort"
	"strings"
	"time"
)

// fixtureZone is the fixed local timezone used by every fixture timestamp so
// geometry is deterministic regardless of the machine timezone.
var fixtureZone = time.FixedZone("CST", 8*60*60)

// FixtureWindow returns the fixed 08:00–20:00 schedule day.
func FixtureWindow() Window {
	start := time.Date(2026, 12, 7, 8, 0, 0, 0, fixtureZone)
	end := time.Date(2026, 12, 7, 20, 0, 0, 0, fixtureZone)
	return Window{Start: start, End: end}
}

// DensitySpecs returns the three presentation presets in display order.
// Density only changes row height, the time scale/ticks and block density;
// the real start/end times of events are never touched.
func DensitySpecs() []DensitySpec {
	return []DensitySpec{
		{
			ID: DensityCompact, Label: "紧凑",
			RowHeight: 44, HeaderHeight: 40, GutterWidth: 128,
			PxPerHour: 46, MajorMinutes: 120, MinorMinutes: 60,
			BlockPadding: 2, BlockFontSize: 11, LaneGap: 2,
			ShowSubtitle: false, CompactLabels: true,
		},
		{
			ID: DensityStandard, Label: "标准",
			RowHeight: 72, HeaderHeight: 44, GutterWidth: 140,
			PxPerHour: 76, MajorMinutes: 60, MinorMinutes: 30,
			BlockPadding: 4, BlockFontSize: 12, LaneGap: 3,
			ShowSubtitle: true, CompactLabels: false,
		},
		{
			ID: DensityLoose, Label: "宽松",
			RowHeight: 104, HeaderHeight: 52, GutterWidth: 156,
			PxPerHour: 118, MajorMinutes: 30, MinorMinutes: 15,
			BlockPadding: 6, BlockFontSize: 13, LaneGap: 4,
			ShowSubtitle: true, CompactLabels: false,
		},
	}
}

// DensitySpecFor returns the preset for d (defaults to standard).
func DensitySpecFor(d Density) DensitySpec {
	for _, spec := range DensitySpecs() {
		if spec.ID == d {
			return spec
		}
	}
	return DensitySpecs()[1]
}

// minutesFromStart returns whole/fractional minutes between t and the window.
func minutesFromStart(t time.Time, window Window) float64 {
	return float64(t.Sub(window.Start).Milliseconds()) / 60000.0
}

// XAtMinutes maps minutes after window start to time-axis pixels.
func XAtMinutes(spec DensitySpec, minutes float64) float64 {
	return minutes / 60.0 * spec.PxPerHour
}

// TimeAtX is the inverse mapping (used by anchor preservation).
func TimeAtX(spec DensitySpec, x float64, window Window) time.Time {
	minutes := x / spec.PxPerHour * 60.0
	return window.Start.Add(time.Duration(minutes*60) * time.Second)
}

// BuildTicks builds the major/minor tick marks for a density.
func BuildTicks(window Window, spec DensitySpec) []Tick {
	totalMinutes := int(window.End.Sub(window.Start).Minutes())
	ticks := make([]Tick, 0, totalMinutes/spec.MinorMinutes+1)
	for offset := 0; offset <= totalMinutes; offset += spec.MinorMinutes {
		at := window.Start.Add(time.Duration(offset) * time.Minute)
		major := offset%spec.MajorMinutes == 0
		ticks = append(ticks, Tick{
			Minutes: offset,
			Label:   at.Format("15:04"),
			X:       round2(XAtMinutes(spec, float64(offset))),
			Major:   major,
		})
	}
	return ticks
}

// FilterEvents applies the client-side filter conditions without changing
// any event time. Empty/"all" dimensions are ignored.
func FilterEvents(events []Event, f Filters) []Event {
	query := strings.ToLower(strings.TrimSpace(f.Query))
	out := make([]Event, 0, len(events))
	for _, ev := range events {
		if f.Category != "" && f.Category != "all" && ev.Category != f.Category {
			continue
		}
		if f.ResourceID != "" && f.ResourceID != "all" && ev.ResourceID != f.ResourceID {
			continue
		}
		if f.Status != "" && f.Status != "all" && ev.Status != f.Status {
			continue
		}
		if query != "" {
			haystack := strings.ToLower(ev.ID + " " + ev.Title + " " + ev.ResourceName + " " + ev.Category)
			if !strings.Contains(haystack, query) {
				continue
			}
		}
		out = append(out, ev)
	}
	return out
}

// sortEventsForLayout orders events by real start then the stable business id.
// Stable-id tie breaking makes overlap lanes reproducible across densities
// and filter changes.
func sortEventsForLayout(events []Event) []Event {
	out := append([]Event(nil), events...)
	sort.SliceStable(out, func(i, j int) bool {
		if !out[i].StartAt.Equal(out[j].StartAt) {
			return out[i].StartAt.Before(out[j].StartAt)
		}
		if !out[i].EndAt.Equal(out[j].EndAt) {
			return out[i].EndAt.Before(out[j].EndAt)
		}
		return out[i].ID < out[j].ID
	})
	return out
}

type layoutComponent struct {
	events []Event
}

// overlapComponents groups transitively overlapping events. Intervals are
// half-open: an event ending exactly when another starts does not overlap.
func overlapComponents(events []Event) []layoutComponent {
	ordered := sortEventsForLayout(events)
	var components []layoutComponent
	var current *layoutComponent
	var componentEnd time.Time
	for _, ev := range ordered {
		if current == nil || !ev.StartAt.Before(componentEnd) {
			components = append(components, layoutComponent{})
			current = &components[len(components)-1]
			componentEnd = ev.EndAt
		} else if ev.EndAt.After(componentEnd) {
			componentEnd = ev.EndAt
		}
		current.events = append(current.events, ev)
	}
	return components
}

// assignLanes greedy interval partitions one component and returns
// eventID -> lane index plus the total lane count.
func assignLanes(component []Event) (map[string]int, int) {
	laneEnds := []time.Time{}
	lanes := map[string]int{}
	for _, ev := range sortEventsForLayout(component) {
		placed := false
		for lane, end := range laneEnds {
			if !ev.StartAt.Before(end) {
				laneEnds[lane] = ev.EndAt
				lanes[ev.ID] = lane
				placed = true
				break
			}
		}
		if !placed {
			laneEnds = append(laneEnds, ev.EndAt)
			lanes[ev.ID] = len(laneEnds) - 1
		}
	}
	return lanes, len(laneEnds)
}

// BuildLayout computes positioned blocks for one density and filter set.
// Horizontal geometry is a pure function of the real times and the density
// scale; density switches never alter event StartAt/EndAt.
func BuildLayout(events []Event, resources []Resource, density Density, filters Filters) GridLayout {
	spec := DensitySpecFor(density)
	window := FixtureWindow()
	visible := FilterEvents(events, filters)
	layout := GridLayout{
		Density:     spec.ID,
		WindowStart: window.Start,
		WindowEnd:   window.End,
		TimeWidth:   round2(XAtMinutes(spec, float64(int(window.End.Sub(window.Start).Minutes())))),
		Ticks:       BuildTicks(window, spec),
		Blocks:      []Block{},
	}
	layout.CanvasWidth = round2(float64(spec.GutterWidth) + layout.TimeWidth)
	layout.CanvasHeight = float64(spec.HeaderHeight + len(resources)*spec.RowHeight)

	for rowIndex, resource := range resources {
		rowEvents := make([]Event, 0)
		for _, ev := range visible {
			if ev.ResourceID == resource.ID {
				rowEvents = append(rowEvents, ev)
			}
		}
		if len(rowEvents) == 0 {
			continue
		}
		rowTop := float64(spec.HeaderHeight + rowIndex*spec.RowHeight)
		areaTop := rowTop + 6
		areaHeight := float64(spec.RowHeight - 12)

		for _, component := range overlapComponents(rowEvents) {
			lanes, laneCount := assignLanes(component.events)
			for _, ev := range component.events {
				lane := lanes[ev.ID]
				startMin := minutesFromStart(ev.StartAt, window)
				durationMin := ev.EndAt.Sub(ev.StartAt).Minutes()
				left := XAtMinutes(spec, startMin)
				width := XAtMinutes(spec, durationMin)
				laneHeight := (areaHeight - float64(laneCount-1)*float64(spec.LaneGap)) / float64(laneCount)
				top := areaTop + float64(lane)*(laneHeight+float64(spec.LaneGap))
				layout.Blocks = append(layout.Blocks, Block{
					EventID:    ev.ID,
					ResourceID: resource.ID,
					RowIndex:   rowIndex,
					Lane:       lane,
					LaneCount:  laneCount,
					Left:       round2(left),
					Width:      round2(width),
					Top:        round2(top),
					Height:     round2(laneHeight),
					StartMs:    ev.StartAt.UnixMilli(),
					EndMs:      ev.EndAt.UnixMilli(),
				})
			}
		}
	}
	// Deterministic block order: row then stable start/id.
	sort.SliceStable(layout.Blocks, func(i, j int) bool {
		if layout.Blocks[i].RowIndex != layout.Blocks[j].RowIndex {
			return layout.Blocks[i].RowIndex < layout.Blocks[j].RowIndex
		}
		if layout.Blocks[i].StartMs != layout.Blocks[j].StartMs {
			return layout.Blocks[i].StartMs < layout.Blocks[j].StartMs
		}
		return layout.Blocks[i].EventID < layout.Blocks[j].EventID
	})
	return layout
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}
