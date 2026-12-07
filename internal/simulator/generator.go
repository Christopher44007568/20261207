package simulator

import (
	"fmt"
	"math/rand"
)

const defaultSeed int64 = 20261207

// Generate builds a fully deterministic scenario from the given seed.
func Generate(seed int64) Scenario {
	if seed == 0 {
		seed = defaultSeed
	}
	rng := rand.New(rand.NewSource(seed))

	sc := Scenario{ID: fmt.Sprintf("focus-relay-%d", seed), Seed: seed}
	sc.Description = "动态区域焦点接力的可重放场景：保存、筛选、翻页、移除、批量更新与快速切换"
	sc.Initial.FocusID = "btn-filter"
	sc.Initial.Regions = initialRegions()

	before := cloneRegions(sc.Initial.Regions)
	focus := sc.Initial.FocusID

	builders := []func(*rand.Rand, []Region, string) (Step, []Region, string){
		stepFilterSuccess,
		stepSaveFailed,
		stepNextPage,
		stepRemoveFocused,
		stepBatchUpdate,
		stepRemoveRegion,
		stepSwitchRun,
		stepStaleRun,
		stepFormFilterSuccess,
		stepFormFilterFailed,
		stepExhaustRegion,
	}

	runID := runIdentity(seed, 1)
	for i, build := range builders {
		step, after, _ := build(rng, before, focus)
		step.Seq = i + 1
		if step.RunID == "" {
			step.RunID = runID
		}
		step.PreviousFocusID = focus
		step.RegionsBefore = cloneRegions(before)
		step.RegionsAfter = cloneRegions(after)
		step.Expect = Resolve(&step)
		sc.Steps = append(sc.Steps, step)
		if !step.Stale {
			focus = step.Expect.FocusID
		}
		before = cloneRegions(after)
	}

	sc.Checksum = Checksum(sc)
	return sc
}

func ctl(id, kind, label, region string, focusable bool) Control {
	return Control{ID: id, Kind: kind, Label: label, Focusable: focusable, RegionID: region}
}

func initialRegions() []Region {
	return []Region{
		{
			ID: "nav", Kind: "navigation", Priority: 1, Order: 1, FallbackID: "nav-container",
			Controls: []Control{
				container("nav-container", "导航区域", "nav"),
				trigger("btn-filter", "button", "筛选按钮", "nav"),
				ctl("nav-page-1", "link", "第 1 页", "nav", true),
				ctl("nav-page-2", "link", "第 2 页", "nav", true),
				ctl("nav-page-next", "link", "下一页", "nav", true),
			},
		},
		{
			ID: "results", Kind: "list", Priority: 2, Order: 2, FallbackID: "results-container",
			Controls: []Control{
				container("results-container", "结果列表区域", "results"),
				ctl("result-item-1", "listitem", "结果条目 1", "results", true),
				ctl("result-item-2", "listitem", "结果条目 2", "results", true),
				ctl("result-item-3", "listitem", "结果条目 3", "results", true),
				ctl("result-save", "button", "保存结果按钮", "results", true),
			},
		},
		{
			ID: "side", Kind: "panel", Priority: 3, Order: 3, FallbackID: "side-container",
			Controls: []Control{
				container("side-container", "侧边筛选面板", "side"),
				ctl("side-option-a", "option", "筛选项 A", "side", true),
				ctl("side-option-b", "option", "筛选项 B", "side", true),
				ctl("side-option-c", "option", "筛选项 C", "side", true),
			},
		},
		{
			ID: "form", Kind: "form", Priority: 4, Order: 4, FallbackID: "form-container",
			Controls: []Control{
				container("form-container", "编辑表单区域", "form"),
				trigger("form-save", "button", "表单保存按钮", "form"),
				trigger("form-filter", "button", "表单筛选按钮", "form"),
				ctl("form-input-name", "textbox", "名称输入框", "form", true),
				ctl("form-input-email", "textbox", "邮箱输入框", "form", true),
			},
		},
	}
}

func container(id, label, region string) Control {
	c := ctl(id, "region", label, region, true)
	c.IsContainer = true
	return c
}

func trigger(id, kind, label, region string) Control {
	c := ctl(id, kind, label, region, true)
	c.IsTrigger = true
	return c
}

func runIdentity(seed int64, generation int) string {
	return fmt.Sprintf("run-%d-%d", seed, generation)
}
