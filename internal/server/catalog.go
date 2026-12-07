package server

import (
	"sort"

	"layoutregression/internal/scenarios"
)

// CatalogHolder 持有场景目录与 web 目录，用于计算锁定素材哈希。
type CatalogHolder struct {
	list   []scenarios.Scenario
	webDir string
}

// NewCatalog 创建目录持有者。
func NewCatalog(webDir string) *CatalogHolder {
	return &CatalogHolder{list: scenarios.All(), webDir: webDir}
}

// List 返回全部场景。
func (c *CatalogHolder) List() []scenarios.Scenario { return c.list }

// Get 按 ID 查找场景。
func (c *CatalogHolder) Get(id string) (scenarios.Scenario, bool) { return scenarios.Get(id) }

// Manifest 返回某场景的素材版本清单（含磁盘文件 sha256）。
func (c *CatalogHolder) Manifest(s scenarios.Scenario) map[string]map[string]any {
	return scenarios.Manifest(s, c.webDir)
}

// sortEventsByRequest 把完成顺序的事件按请求中的场景顺序稳定排序。
func sortEventsByRequest(events []ItemEvent, order map[string]int) {
	sort.SliceStable(events, func(i, j int) bool {
		return order[events[i].ScenarioID] < order[events[j].ScenarioID]
	})
}
