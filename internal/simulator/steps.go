package simulator

import "math/rand"

// Each builder receives the live tree and current focus, returns the recorded
// step, the post-update tree and the focus that the oracle settled on.
type stepBuilder func(rng *rand.Rand, before []Region, focus string) (Step, []Region, string)

func stepFilterSuccess(rng *rand.Rand, before []Region, focus string) (Step, []Region, string) {
	after := cloneRegions(before)
	replaceControls(&after, "results",
		container("results-container", "结果列表区域", "results"),
		ctl("result-item-1", "listitem", "筛选后的结果条目 1", "results", true),
		ctl("result-item-2", "listitem", "筛选后的结果条目 2", "results", true),
		ctl("result-save", "button", "保存结果按钮", "results", true),
	)
	jitter(rng)
	s := Step{Op: "filter", Action: "filter", TriggerID: "btn-filter", UpdatedRegions: []string{"results", "side"}}
	return s, after, ""
}

func stepSaveFailed(rng *rand.Rand, before []Region, focus string) (Step, []Region, string) {
	after := cloneRegions(before)
	jitter(rng)
	s := Step{Op: "save_failed", Action: "save", TriggerID: "result-save", UpdatedRegions: []string{"results"}}
	return s, after, ""
}

func stepNextPage(rng *rand.Rand, before []Region, focus string) (Step, []Region, string) {
	after := cloneRegions(before)
	replaceControls(&after, "nav",
		container("nav-container", "导航区域", "nav"),
		trigger("btn-filter", "button", "筛选按钮", "nav"),
		ctl("nav-page-2", "link", "第 2 页", "nav", true),
		ctl("nav-page-3", "link", "第 3 页", "nav", true),
		ctl("nav-page-next", "link", "下一页", "nav", true),
	)
	jitter(rng)
	s := Step{Op: "next_page", Action: "paginate", TriggerID: "nav-page-next", UpdatedRegions: []string{"nav"}}
	return s, after, ""
}

func stepRemoveFocused(rng *rand.Rand, before []Region, focus string) (Step, []Region, string) {
	after := cloneRegions(before)
	removeControl(&after, "results", "result-item-1")
	jitter(rng)
	s := Step{Op: "remove_control", UpdatedRegions: []string{"results"}}
	return s, after, ""
}

func stepBatchUpdate(rng *rand.Rand, before []Region, focus string) (Step, []Region, string) {
	after := cloneRegions(before)
	replaceControls(&after, "nav",
		container("nav-container", "导航区域", "nav"),
		trigger("btn-filter", "button", "筛选按钮", "nav"),
		ctl("nav-page-2", "link", "第 2 页", "nav", true),
		ctl("nav-page-3", "link", "第 3 页", "nav", true),
		ctl("nav-page-next", "link", "下一页", "nav", true),
	)
	replaceControls(&after, "results",
		container("results-container", "结果列表区域", "results"),
		ctl("result-item-2", "listitem", "批量更新后的结果条目 2", "results", true),
		ctl("result-item-4", "listitem", "批量更新后的结果条目 4", "results", true),
		ctl("result-save", "button", "保存结果按钮", "results", true),
	)
	jitter(rng)
	s := Step{Op: "batch_update", UpdatedRegions: []string{"nav", "results"}}
	return s, after, ""
}

func stepRemoveRegion(rng *rand.Rand, before []Region, focus string) (Step, []Region, string) {
	after := cloneRegions(before)
	for i := range after {
		if after[i].ID == "results" {
			after[i].Removed = true
			after[i].Controls = nil
		}
	}
	jitter(rng)
	s := Step{Op: "remove_region", UpdatedRegions: []string{"results"}}
	return s, after, ""
}

func jitter(rng *rand.Rand) {
	// Consumes RNG so later fixtures stay anchored to the seed deterministically
	// while still exercising the seeded random source on every step.
	_ = rng.Intn(1000)
}

func replaceControls(regions *[]Region, id string, controls ...Control) {
	for i := range *regions {
		if (*regions)[i].ID == id {
			(*regions)[i].Controls = controls
			return
		}
	}
}

func removeControl(regions *[]Region, regionID, controlID string) {
	for i := range *regions {
		if (*regions)[i].ID != regionID {
			continue
		}
		kept := (*regions)[i].Controls[:0]
		for _, c := range (*regions)[i].Controls {
			if c.ID != controlID {
				kept = append(kept, c)
			}
		}
		(*regions)[i].Controls = kept
	}
}

func cloneRegions(in []Region) []Region {
	out := make([]Region, len(in))
	for i, r := range in {
		out[i] = r
		if r.Controls != nil {
			out[i].Controls = append([]Control(nil), r.Controls...)
		}
	}
	return out
}
