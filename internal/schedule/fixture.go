package schedule

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"time"
)

// at builds a fixed timestamp on the fixture day in the fixed +08:00 zone.
func at(hour, minute int) time.Time {
	return time.Date(2026, 12, 7, hour, minute, 0, 0, fixtureZone)
}

// FixtureResources are the stable grid rows.
func FixtureResources() []Resource {
	return []Resource{
		{ID: "res-studio-a", Name: "摄影棚 A", Kind: "studio"},
		{ID: "res-meeting-1", Name: "一号会议室", Kind: "meeting-room"},
		{ID: "res-edit-bay", Name: "剪辑工位 B", Kind: "edit-bay"},
		{ID: "res-rehearsal", Name: "排练厅", Kind: "rehearsal-hall"},
	}
}

// PrimarySource is the source object bound to the multi-density stage.
func PrimarySource() Source {
	return Source{
		ID:    "src-sched-fixture",
		Kind:  "go-request-proxy",
		Label: "Go 请求代理 · 多密度排期固定字段样例",
		URI:   "fixture://sched-grid/multi-density/v1.3.0",
	}
}

// ExtraSources are the other registered source objects in the local proxy.
func ExtraSources() []Source {
	return []Source{
		{
			ID: "src-ops-calendar", Kind: "calendar-export",
			Label: "运营日历导出（2026-12）",
			URI:   "fixture://ops-calendar/2026-12.ics",
		},
		{
			ID: "src-room-board", Kind: "room-board-snapshot",
			Label: "场地看板快照",
			URI:   "fixture://room-board/2026-12-07.json",
		},
	}
}

// FailureNodes is the ordered pipeline node list for failure injection.
func FailureNodes() []string {
	return []string{"resolve-source", "normalize-fields", "build-layout", "confirm-schedule"}
}

// Descriptor returns the stage identity. source, version and failureNode are
// all mandatory when the stage is (re)entered.
func Descriptor(source Source) StageDescriptor {
	return StageDescriptor{
		StageID:      StageID,
		StageName:    StageName,
		Source:       source,
		Version:      Version,
		FailureNode:  DefaultFailureNode,
		FailureNodes: FailureNodes(),
		FieldSet:     append([]string(nil), FixedFields...),
	}
}

// FixtureEvents is the deterministic event set. Every event carries exactly
// the FixedFields; times are real instants and are never density dependent.
func FixtureEvents() []Event {
	return []Event{
		// 摄影棚 A：一组含重叠的拍摄排期，用于稳定标识车道重排。
		{ID: "evt-01", Title: "晨光产品片 · 主镜头拍摄", ResourceID: "res-studio-a", ResourceName: "摄影棚 A", Category: "拍摄", Status: "confirmed", StartAt: at(8, 0), EndAt: at(9, 30), Priority: "high"},
		{ID: "evt-02", Title: "棚内口播补拍", ResourceID: "res-studio-a", ResourceName: "摄影棚 A", Category: "拍摄", Status: "confirmed", StartAt: at(9, 0), EndAt: at(10, 0), Priority: "high"},
		{ID: "evt-03", Title: "灯光调整与试拍", ResourceID: "res-studio-a", ResourceName: "摄影棚 A", Category: "拍摄", Status: "pending", StartAt: at(9, 30), EndAt: at(10, 30), Priority: "normal"},
		{ID: "evt-04", Title: "特写镜头加拍", ResourceID: "res-studio-a", ResourceName: "摄影棚 A", Category: "拍摄", Status: "pending", StartAt: at(10, 15), EndAt: at(11, 30), Priority: "normal"},
		{ID: "evt-05", Title: "素材回看与场记核对", ResourceID: "res-studio-a", ResourceName: "摄影棚 A", Category: "拍摄", Status: "completed", StartAt: at(13, 0), EndAt: at(14, 0), Priority: "low"},

		// 一号会议室。
		{ID: "evt-06", Title: "每日站会", ResourceID: "res-meeting-1", ResourceName: "一号会议室", Category: "会议", Status: "completed", StartAt: at(8, 30), EndAt: at(9, 30), Priority: "normal"},
		{ID: "evt-07", Title: "客户方案评审", ResourceID: "res-meeting-1", ResourceName: "一号会议室", Category: "会议", Status: "confirmed", StartAt: at(9, 30), EndAt: at(11, 0), Priority: "high"},
		{ID: "evt-08", Title: "预算沟通", ResourceID: "res-meeting-1", ResourceName: "一号会议室", Category: "会议", Status: "pending", StartAt: at(10, 30), EndAt: at(11, 30), Priority: "normal"},
		{ID: "evt-09", Title: "周度排期同步", ResourceID: "res-meeting-1", ResourceName: "一号会议室", Category: "会议", Status: "confirmed", StartAt: at(14, 0), EndAt: at(15, 30), Priority: "normal"},

		// 剪辑工位 B。
		{ID: "evt-10", Title: "粗剪交付", ResourceID: "res-edit-bay", ResourceName: "剪辑工位 B", Category: "后期", Status: "confirmed", StartAt: at(9, 0), EndAt: at(12, 0), Priority: "high"},
		{ID: "evt-11", Title: "字幕校对", ResourceID: "res-edit-bay", ResourceName: "剪辑工位 B", Category: "后期", Status: "pending", StartAt: at(10, 0), EndAt: at(11, 0), Priority: "normal"},
		{ID: "evt-12", Title: "混音终审", ResourceID: "res-edit-bay", ResourceName: "剪辑工位 B", Category: "后期", Status: "pending", StartAt: at(15, 0), EndAt: at(17, 0), Priority: "high"},

		// 排练厅。
		{ID: "evt-13", Title: "晚会节目排练", ResourceID: "res-rehearsal", ResourceName: "排练厅", Category: "排练", Status: "confirmed", StartAt: at(10, 0), EndAt: at(12, 0), Priority: "normal"},
		{ID: "evt-14", Title: "走位与灯光合成", ResourceID: "res-rehearsal", ResourceName: "排练厅", Category: "排练", Status: "pending", StartAt: at(11, 0), EndAt: at(12, 30), Priority: "normal"},
		{ID: "evt-15", Title: "带妆彩排联排", ResourceID: "res-rehearsal", ResourceName: "排练厅", Category: "排练", Status: "confirmed", StartAt: at(16, 0), EndAt: at(18, 0), Priority: "high"},
	}
}

// DeterministicRequestID derives a stable id from the request coordinates so
// repeated test calls with the same parameters return the same request id.
func DeterministicRequestID(density string, query string) string {
	sum := sha256.Sum256([]byte(density + "|" + query))
	return "req-" + hex.EncodeToString(sum[:6])
}

// BuildGridResponse assembles the fixed-field envelope. The layout is computed
// for the requested density while events/times are the immutable fixture.
func BuildGridResponse(density Density, source Source, query string, now time.Time) GridResponse {
	density = NormalizeDensity(string(density))
	window := FixtureWindow()
	events := FixtureEvents()
	resources := FixtureResources()
	return GridResponse{
		RequestID:   DeterministicRequestID(string(density), query),
		StageID:     StageID,
		StageName:   StageName,
		Source:      source,
		Version:     Version,
		FailureNode: DefaultFailureNode,
		FieldSet:    append([]string(nil), FixedFields...),
		Density:     density,
		Window:      window,
		Resources:   resources,
		Events:      events,
		Layout:      BuildLayout(events, resources, density, Filters{}),
		History:     []HistoryEntry{},
		GeneratedAt: now,
	}
}

// ValidateDescriptor returns the missing mandatory identity fields.
// Re-entering the stage is rejected unless source, version and failureNode
// are all present and non-empty.
func ValidateDescriptor(d StageDescriptor) []string {
	var missing []string
	if d.Source.ID == "" && d.Source.URI == "" && d.Source.Label == "" {
		missing = append(missing, "source")
	}
	if d.Version == "" {
		missing = append(missing, "version")
	}
	if d.FailureNode == "" {
		missing = append(missing, "failureNode")
	}
	return missing
}

// StageErrorForFailure builds the normalized error for an injected node fault.
func StageErrorForFailure(node, sourceURI string) StageError {
	if node == "" {
		node = DefaultFailureNode
	}
	return StageError{
		Code:        "NODE_FAILURE",
		Message:     fmt.Sprintf("多密度环节在节点 %s 注入失败", node),
		FailureNode: node,
		AtStep:      node,
		Source:      sourceURI,
	}
}
