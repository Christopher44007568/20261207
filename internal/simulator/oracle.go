package simulator

import (
	"fmt"
	"sort"
)

// Resolve is the deterministic focus oracle. The JS relay implements the same
// rules; fixtures carry its verdicts so cross-language agreement can be tested.
func Resolve(s *Step) StepExpect {
	if s.Stale {
		return StepExpect{
			Behavior:        "stale_ignored",
			FocusID:         s.PreviousFocusID,
			Announce:        "",
			Announced:       false,
			Stale:           true,
			FinalFocusCount: 0,
		}
	}

	if s.Op == "save_failed" || s.Op == "filter_failed" {
		label := controlLabel(s.RegionsBefore, s.TriggerID)
		verb := "保存"
		if s.Op == "filter_failed" {
			verb = "筛选"
		}
		return StepExpect{
			Behavior:        "return_trigger",
			FocusID:         s.TriggerID,
			Announce:        fmt.Sprintf("%s失败，焦点已返回触发操作的控件：%s", verb, label),
			Announced:       true,
			FinalFocusCount: 1,
		}
	}

	updated := updatedSet(s.UpdatedRegions)
	after := liveRegions(s.RegionsAfter)

	if c, ok := findControl(s.RegionsAfter, s.PreviousFocusID); ok && c.Focusable && updated[c.RegionID] {
		return applied("retain_original", c, after, updated,
			fmt.Sprintf("动态区域已更新，原控件仍可用，焦点保持在：%s", c.Label))
	}

	// Removal operations first try to keep the user in the nearest same-kind
	// live region; generic updates instead follow business priority.
	if s.Op == "remove_control" || s.Op == "remove_region" {
		if _, ok := findControl(s.RegionsBefore, s.PreviousFocusID); ok {
			prev, _ := findControl(s.RegionsBefore, s.PreviousFocusID)
			if c, ok := nearestSameKind(after, s.RegionsBefore, prev, updated); ok {
				return applied("nearest_same_kind", c, after, updated,
					fmt.Sprintf("原控件已被移除，焦点进入最近的同类区域控件：%s", c.Label))
			}
		}
	}

	region := highestPriority(after, updated)
	if region.ID == "" {
		// The only updated region was itself removed: relocate to the most
		// important live region instead of ever jumping to the page top.
		region = highestPriority(after, map[string]bool{})
	}
	if c, ok := firstFocusable(region, prevKind(s.RegionsBefore, s.PreviousFocusID)); ok {
		if c.IsContainer {
			return applied("fallback_container", c, after, updated,
				fmt.Sprintf("区域内暂无可聚焦控件，焦点落到区域容器：%s", c.Label))
		}
		return applied("priority_target", c, after, updated,
			fmt.Sprintf("动态区域已按业务优先级更新，焦点切换到：%s", c.Label))
	}

	fallback, _ := findControl(s.RegionsAfter, region.FallbackID)
	return StepExpect{
		Behavior:        "fallback_container",
		FocusID:         fallback.ID,
		RegionID:        region.ID,
		Announce:        fmt.Sprintf("区域内暂无可聚焦控件，焦点落到区域容器：%s", fallback.Label),
		Announced:       true,
		FinalFocusCount: 1,
	}
}

func applied(behavior string, c Control, after []Region, updated map[string]bool, msg string) StepExpect {
	regionID := c.RegionID
	if r, ok := findRegion(after, c.RegionID); ok {
		regionID = r.ID
	}
	return StepExpect{
		Behavior:        behavior,
		FocusID:         c.ID,
		RegionID:        regionID,
		Announce:        msg,
		Announced:       true,
		FinalFocusCount: 1,
	}
}

func updatedSet(ids []string) map[string]bool {
	m := map[string]bool{}
	for _, id := range ids {
		m[id] = true
	}
	return m
}

func liveRegions(regions []Region) []Region {
	out := make([]Region, 0, len(regions))
	for _, r := range regions {
		if !r.Removed {
			out = append(out, r)
		}
	}
	return out
}

func findRegion(regions []Region, id string) (Region, bool) {
	for _, r := range regions {
		if r.ID == id {
			return r, true
		}
	}
	return Region{}, false
}

func findControl(regions []Region, id string) (Control, bool) {
	for _, r := range regions {
		for _, c := range r.Controls {
			if c.ID == id {
				return c, true
			}
		}
	}
	return Control{}, false
}

func controlLabel(regions []Region, id string) string {
	if c, ok := findControl(regions, id); ok {
		return c.Label
	}
	return id
}

func prevKind(before []Region, id string) string {
	if c, ok := findControl(before, id); ok {
		return c.Kind
	}
	return ""
}

func highestPriority(regions []Region, updated map[string]bool) Region {
	candidates := make([]Region, 0, len(regions))
	for _, r := range regions {
		if len(updated) == 0 || updated[r.ID] {
			candidates = append(candidates, r)
		}
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].Priority != candidates[j].Priority {
			return candidates[i].Priority < candidates[j].Priority
		}
		return candidates[i].Order < candidates[j].Order
	})
	if len(candidates) == 0 {
		return Region{}
	}
	return candidates[0]
}

func firstFocusable(r Region, preferredKind string) (Control, bool) {
	if preferredKind != "" {
		for _, c := range r.Controls {
			if c.Focusable && c.Kind == preferredKind {
				return c, true
			}
		}
	}
	for _, c := range r.Controls {
		if c.Focusable {
			return c, true
		}
	}
	return Control{}, false
}

// nearestSameKind locates the closest updated region (by display order) that
// still offers a focusable control of the removed control's kind. The anchor
// order is read from the before-snapshot so fully removed regions still work.
func nearestSameKind(after, before []Region, prev Control, updated map[string]bool) (Control, bool) {
	prevRegion, ok := findRegion(before, prev.RegionID)
	if !ok {
		prevRegion, _ = findRegion(after, prev.RegionID)
	}
	_, anchorLive := findRegion(after, prev.RegionID)
	type candidate struct {
		c        Control
		distance int
		order    int
	}
	var best candidate
	found := false
	for _, r := range after {
		if r.Removed {
			continue
		}
		// When the anchor region was removed entirely every live region is a
		// valid relocation target; otherwise only updated regions participate.
		if anchorLive && !updated[r.ID] {
			continue
		}
		for _, c := range r.Controls {
			if !c.Focusable || c.Kind != prev.Kind {
				continue
			}
			d := absInt(r.Order - prevRegion.Order)
			if !found || d < best.distance || (d == best.distance && r.Order < best.order) {
				best = candidate{c: c, distance: d, order: r.Order}
				found = true
			}
		}
	}
	return best.c, found
}

func absInt(v int) int {
	if v < 0 {
		return -v
	}
	return v
}
