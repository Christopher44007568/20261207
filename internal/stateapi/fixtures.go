package stateapi

type Fixture struct {
	Snapshot map[string]any
	Data     []map[string]any
}

var fixtures = map[int]Fixture{
	1: {
		Snapshot: map[string]any{
			"version":      1,
			"componentId":  "workspace",
			"expanded":     []any{"item-1"},
			"selected":     []any{"item-2"},
			"draft":        map[string]any{"workspace-notes": "v1 草稿"},
			"scroll":       map[string]any{"item-list": 64, "detail-scroll": 12},
			"filters":      map[string]any{"item-list": "selected"},
			"legacyOptIn":  true,
			"savedByBuild": "component-state-v1",
		},
		Data: []map[string]any{
			{
				"id":          "item-1",
				"title":       "旧版展开项",
				"description": "由 Go v1 数据源返回",
			},
			{
				"id":          "item-2",
				"title":       "旧版选择项",
				"description": "由 Go v1 数据源返回",
			},
		},
	},
	2: {
		Snapshot: map[string]any{
			"schema":           "component-state/v2",
			"componentId":      "workspace",
			"componentVersion": 2,
			"expandedItems":    []any{"item-1"},
			"selectedItems":    []any{"item-3"},
			"drafts": map[string]any{
				"workspace-notes": "v2 草稿",
				"item:item-1":     "v2 局部草稿",
			},
			"scrollPositions": map[string]any{
				"item-list":     map[string]any{"top": 96, "left": 0},
				"detail-scroll": map[string]any{"top": 20, "left": 0},
				"draft-scroll":  map[string]any{"top": 8, "left": 0},
			},
			"filters":     map[string]any{"item-list": "expanded"},
			"savedAt":     "2026-12-07T00:00:00Z",
			"sourceBuild": "component-state-v2",
		},
		Data: []map[string]any{
			{
				"id":          "item-1",
				"title":       "v2 展开项",
				"description": "由 Go v2 数据源返回",
			},
			{
				"id":          "item-2",
				"title":       "v2 普通项",
				"description": "由 Go v2 数据源返回",
			},
			{
				"id":          "item-3",
				"title":       "v2 选择项",
				"description": "由 Go v2 数据源返回",
			},
		},
	},
}
