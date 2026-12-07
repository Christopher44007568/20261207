package simulator

import "math/rand"

// stepSwitchRun models the user retargeting to another dynamic area. The new
// execution gets an independent run identity; later stale steps are fenced off.
func stepSwitchRun(rng *rand.Rand, before []Region, focus string) (Step, []Region, string) {
	after := cloneRegions(before)
	replaceControls(&after, "form",
		container("form-container", "编辑表单区域", "form"),
		trigger("form-save", "button", "表单保存按钮", "form"),
		trigger("form-filter", "button", "表单筛选按钮", "form"),
		ctl("form-input-name", "textbox", "名称输入框（已切换）", "form", true),
		ctl("form-input-email", "textbox", "邮箱输入框（已切换）", "form", true),
		ctl("form-input-phone", "textbox", "电话输入框", "form", true),
	)
	jitter(rng)
	s := Step{
		Op:             "switch_run",
		Action:         "retarget",
		RunID:          runIdentity(rng.Int63()&0xffff, 2),
		UpdatedRegions: []string{"form"},
	}
	return s, after, ""
}

// stepStaleRun is an update from the previous run arriving after the switch.
// The relay must discard it without moving focus or emitting an announcement.
func stepStaleRun(rng *rand.Rand, before []Region, focus string) (Step, []Region, string) {
	after := cloneRegions(before)
	replaceControls(&after, "form",
		container("form-container", "编辑表单区域", "form"),
		trigger("form-save", "button", "表单保存按钮", "form"),
		trigger("form-filter", "button", "表单筛选按钮", "form"),
		ctl("form-input-name", "textbox", "名称输入框（过期更新）", "form", true),
		ctl("form-input-email", "textbox", "邮箱输入框（过期更新）", "form", true),
	)
	jitter(rng)
	s := Step{
		Op:             "stale_update",
		RunID:          "stale-run-from-previous-target",
		Stale:          true,
		UpdatedRegions: []string{"form"},
	}
	return s, after, ""
}

func stepFormFilterSuccess(rng *rand.Rand, before []Region, focus string) (Step, []Region, string) {
	after := cloneRegions(before)
	replaceControls(&after, "form",
		container("form-container", "编辑表单区域", "form"),
		trigger("form-save", "button", "表单保存按钮", "form"),
		trigger("form-filter", "button", "表单筛选按钮", "form"),
		ctl("form-input-name", "textbox", "筛选后的名称输入框", "form", true),
	)
	jitter(rng)
	s := Step{Op: "filter", Action: "filter", TriggerID: "form-filter", UpdatedRegions: []string{"form"}}
	return s, after, ""
}

func stepFormFilterFailed(rng *rand.Rand, before []Region, focus string) (Step, []Region, string) {
	after := cloneRegions(before)
	jitter(rng)
	s := Step{Op: "filter_failed", Action: "filter", TriggerID: "form-filter", UpdatedRegions: []string{"form"}}
	return s, after, ""
}

// stepExhaustRegion removes every focusable control except the container,
// exercising the never-jump-to-top fallback to the region container itself.
func stepExhaustRegion(rng *rand.Rand, before []Region, focus string) (Step, []Region, string) {
	after := cloneRegions(before)
	replaceControls(&after, "side",
		container("side-container", "侧边筛选面板", "side"),
		ctl("side-status", "status", "暂无可用筛选项", "side", false),
	)
	jitter(rng)
	s := Step{Op: "exhaust_region", UpdatedRegions: []string{"side"}}
	return s, after, ""
}
