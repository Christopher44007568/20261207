package accessible

import "fmt"

// 场景名常量。
const (
	ScenarioStandard   = "standard"    // 常规多分组
	ScenarioEmptyGroup = "empty-group" // 含空分组
	ScenarioSingleItem = "single-item" // 仅一个条目
	ScenarioDense      = "dense"       // 大分组压力场景
	ScenarioMixedTypes = "mixed-types" // 多类型与受限分组
)

// scenarioBuilders 将场景名映射到边界数据生成函数。
var scenarioBuilders = map[string]func() ([]Group, []Item){
	ScenarioStandard:   standardScenario,
	ScenarioEmptyGroup: emptyGroupScenario,
	ScenarioSingleItem: singleItemScenario,
	ScenarioDense:      denseScenario,
	ScenarioMixedTypes: mixedTypesScenario,
}

func item(id, group, label, typ, assignee string, estimate, order int) Item {
	return Item{
		ID:       id,
		GroupID:  group,
		Label:    label,
		Type:     typ,
		Assignee: assignee,
		Estimate: estimate,
		Order:    order,
	}
}

// standardScenario 提供三个分组、每组建制完整的常规数据。
func standardScenario() ([]Group, []Item) {
	groups := []Group{
		{ID: "todo", Title: "待办", Accepts: []string{"task", "bug"}},
		{ID: "doing", Title: "进行中", Accepts: []string{"task", "bug"}},
		{ID: "done", Title: "已完成", Accepts: []string{"task", "bug"}},
	}
	items := []Item{
		item("t-1", "todo", "梳理需求", "task", "阿黎", 3, 0),
		item("t-2", "todo", "修复登录回退", "bug", "小舟", 2, 1),
		item("t-3", "todo", "补充埋点", "task", "", 0, 2),
		item("d-1", "doing", "实现拖拽排序", "task", "阿黎", 5, 0),
		item("d-2", "doing", "处理快捷键冲突", "bug", "", 0, 1),
		// 边界：缺少受理人/工时，同步前置条件不满足时应暂停而非造假。
		item("f-1", "done", "旧版报表下线", "task", "", 0, 0),
	}
	return groups, items
}

// emptyGroupScenario 包含一个没有任何条目的分组。
func emptyGroupScenario() ([]Group, []Item) {
	groups := []Group{
		{ID: "backlog", Title: "需求池", Accepts: []string{"task"}},
		{ID: "empty", Title: "空分组", Accepts: []string{"task", "bug"}},
		{ID: "archive", Title: "归档", Accepts: []string{"bug"}},
	}
	items := []Item{
		item("b-1", "backlog", "空分组占位验证", "task", "小舟", 1, 0),
		item("a-1", "archive", "历史缺陷复盘", "bug", "阿黎", 2, 0),
	}
	return groups, items
}

// singleItemScenario 只有一个分组、一个条目。
func singleItemScenario() ([]Group, []Item) {
	groups := []Group{
		{ID: "only", Title: "唯一分组", Accepts: []string{"task"}},
	}
	items := []Item{
		item("only-1", "only", "唯一条目", "task", "阿黎", 1, 0),
	}
	return groups, items
}

// denseScenario 生成大分组，验证渲染与排序的稳定性。
func denseScenario() ([]Group, []Item) {
	groups := []Group{
		{ID: "inbox", Title: "收件箱", Accepts: []string{"task", "bug"}},
		{ID: "triaged", Title: "已分诊", Accepts: []string{"task", "bug"}},
	}
	items := make([]Item, 0, 64)
	for i := 0; i < 48; i++ {
		typ := "task"
		if i%5 == 4 {
			typ = "bug"
		}
		items = append(items, item(
			fmt.Sprintf("n-%02d", i), "inbox",
			fmt.Sprintf("批量条目 %02d", i), typ, "轮值", 1, i))
	}
	for i := 0; i < 6; i++ {
		items = append(items, item(
			fmt.Sprintf("g-%02d", i), "triaged",
			fmt.Sprintf("已分诊 %02d", i), "task", "小舟", 2, i))
	}
	return groups, items
}

// mixedTypesScenario 提供多种类型与受限 Accepts，验证合法放置高亮。
func mixedTypesScenario() ([]Group, []Item) {
	groups := []Group{
		{ID: "dev", Title: "研发", Accepts: []string{"task", "bug"}},
		{ID: "design", Title: "设计", Accepts: []string{"design"}},
		{ID: "qa", Title: "测试", Accepts: []string{"bug", "design"}},
	}
	items := []Item{
		item("m-1", "dev", "接口联调", "task", "阿黎", 3, 0),
		item("m-2", "dev", "崩溃修复", "bug", "小舟", 2, 1),
		item("m-3", "design", "空状态插画", "design", "", 0, 0),
		item("m-4", "qa", "回归验证", "bug", "", 0, 0),
	}
	return groups, items
}
