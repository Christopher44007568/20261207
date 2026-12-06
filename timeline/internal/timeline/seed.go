package timeline

import "time"

func utc(day int, hour int) time.Time {
	return time.Date(2026, time.January, day, hour, 0, 0, 0, time.UTC)
}

// SeedEvents 返回确定性的演示数据，ID 为跨更新稳定的业务主键。
func SeedEvents() []Event {
	base := []struct {
		id, title, owner, kind, status, detail string
		startDay, startHour, durHours          int
	}{
		{"evt-01", "立项评审", "林岚", "milestone", "done", "明确项目目标与干系人。", 2, 9, 2},
		{"evt-02", "需求调研", "林岚", "task", "done", "访谈 8 位核心用户。", 3, 9, 72},
		{"evt-03", "原型设计", "周舟", "design", "done", "产出低保真与高保真原型。", 6, 10, 96},
		{"evt-04", "技术选型", "陈默", "task", "done", "确定前后端与存储方案。", 8, 14, 24},
		{"evt-05", "架构设计", "陈默", "design", "done", "划分模块与接口契约。", 11, 9, 48},
		{"evt-06", "数据建模", "陈默", "task", "active", "稳定 ID 与视口契约设计。", 12, 9, 30},
		{"evt-07", "前端开发", "周舟", "task", "active", "横向时间轴视口管理。", 14, 9, 120},
		{"evt-08", "后端开发", "陈默", "task", "active", "Go 数据服务与写回确认。", 15, 9, 120},
		{"evt-09", "联调对接", "周舟", "task", "pending", "前后端契约联调。", 21, 10, 48},
		{"evt-10", "性能测试", "林岚", "qa", "pending", "缩放/拖动/筛选压测。", 24, 9, 36},
		{"evt-11", "验收准备", "林岚", "qa", "pending", "验收用例与回归清单。", 27, 9, 24},
		{"evt-12", "上线评审", "林岚", "milestone", "pending", "里程碑评审与发布。", 30, 14, 3},
	}
	out := make([]Event, 0, len(base))
	for _, b := range base {
		start := utc(b.startDay, b.startHour)
		out = append(out, Event{
			ID:        b.id,
			Title:     b.title,
			Owner:     b.owner,
			Kind:      b.kind,
			Status:    b.status,
			StartAt:   start,
			EndAt:     start.Add(time.Duration(b.durHours) * time.Hour),
			UpdatedAt: start,
			Detail:    b.detail,
		})
	}
	return out
}

// DefaultWindow 返回初始视口（2026-01-01 ~ 2026-02-02 UTC）。
func DefaultWindow() Window {
	return Window{Start: utc(1, 0), End: utc(33, 0)}
}

// Facets 返回可用于筛选的维度。
func Facets(events []Event) (kinds, statuses, owners []string) {
	kindSet, statusSet, ownerSet := map[string]struct{}{}, map[string]struct{}{}, map[string]struct{}{}
	for _, ev := range events {
		kindSet[ev.Kind] = struct{}{}
		statusSet[ev.Status] = struct{}{}
		ownerSet[ev.Owner] = struct{}{}
	}
	for k := range kindSet {
		kinds = append(kinds, k)
	}
	for k := range statusSet {
		statuses = append(statuses, k)
	}
	for k := range ownerSet {
		owners = append(owners, k)
	}
	return
}
