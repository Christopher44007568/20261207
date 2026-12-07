package catalog

import (
	"errors"
	"fmt"
	"strings"
)

const (
	DefaultSliceSize = 120
	DefaultPageSize  = 250000
)

var (
	ErrUnknownPage = errors.New("未知页")
	ErrBadRange    = errors.New("无效的分页范围")
)

type Page struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Description string `json:"description"`
	Total       int    `json:"total"`
}

type Record struct {
	ID        string `json:"id"`
	Page      string `json:"page"`
	Index     int    `json:"index"`
	Global    int    `json:"global"`
	Slice     int    `json:"slice"`
	Title     string `json:"title"`
	Subtitle  string `json:"subtitle"`
	Status    string `json:"status"`
	Owner     string `json:"owner"`
	UpdatedAt string `json:"updatedAt"`
	Duration  string `json:"duration"`
}

type Catalog struct {
	pages []Page
}

func New() *Catalog {
	return &Catalog{pages: []Page{
		{ID: "audit", Label: "审计日志", Description: "权限、配置与数据访问变更", Total: DefaultPageSize},
		{ID: "orders", Label: "订单流水", Description: "跨区域订单与结算事件", Total: DefaultPageSize},
		{ID: "sensors", Label: "传感器样本", Description: "边缘设备上报的时序样本", Total: DefaultPageSize},
		{ID: "visits", Label: "访问记录", Description: "页面浏览与漏斗埋点", Total: DefaultPageSize},
	}}
}

func (c *Catalog) Pages() []Page {
	out := make([]Page, len(c.pages))
	copy(out, c.pages)
	return out
}

func (c *Catalog) FindPage(id string) (Page, bool) {
	for _, page := range c.pages {
		if page.ID == id {
			return page, true
		}
	}
	return Page{}, false
}

func (c *Catalog) Fetch(pageID string, start, limit int) ([]Record, Page, error) {
	page, ok := c.FindPage(pageID)
	if !ok {
		return nil, Page{}, fmt.Errorf("%w: %q", ErrUnknownPage, pageID)
	}
	if start < 0 || start >= page.Total {
		return nil, page, fmt.Errorf("%w: start=%d，应在 [0,%d)", ErrBadRange, start, page.Total)
	}
	if limit < 1 || limit > 500 {
		return nil, page, fmt.Errorf("%w: limit=%d，应在 [1,500]", ErrBadRange, limit)
	}
	end := start + limit
	if end > page.Total {
		end = page.Total
	}
	records := make([]Record, 0, end-start)
	for i := start; i < end; i++ {
		records = append(records, makeRecord(page, i))
	}
	return records, page, nil
}

func makeRecord(page Page, index int) Record {
	statuses := []string{"正常", "关注", "待复核", "异常"}
	owners := []string{"林舟", "周遥", "陈禾", "叶澄", "许临"}
	verbs := map[string][]string{
		"audit":   {"角色权限变更", "数据导出申请", "配置项回滚", "访问策略更新"},
		"orders":  {"跨境订单结算", "退款审核通过", "支付渠道切换", "发票重开"},
		"sensors": {"温度漂移告警", "设备心跳恢复", "采样批次补传", "校准参数下发"},
		"visits":  {"活动页转化", "搜索结果点击", "推荐位曝光", "会话超时"},
	}
	choices := verbs[page.ID]
	status := statuses[(index*7)%len(statuses)]
	title := choices[(index*3)%len(choices)]
	return Record{
		ID:        fmt.Sprintf("%s-%06d", page.ID, index+1),
		Page:      page.ID,
		Index:     index + 1,
		Global:    pageOrdinal(page.ID)*page.Total + index + 1,
		Slice:     index / DefaultSliceSize,
		Title:     fmt.Sprintf("%s · %s", page.Label, title),
		Subtitle:  fmt.Sprintf("批次 %s-%03d，由 %s 复核", strings.ToUpper(page.ID), ((index/97)%250)+1, owners[(index*11)%len(owners)]),
		Status:    status,
		Owner:     owners[(index*5)%len(owners)],
		UpdatedAt: fmt.Sprintf("2026-12-%02d %02d:%02d", (index%28)+1, (index*13)%24, (index*17)%60),
		Duration:  fmt.Sprintf("%dms", 12+(index*19)%860),
	}
}

func pageOrdinal(id string) int {
	switch id {
	case "audit":
		return 0
	case "orders":
		return 1
	case "sensors":
		return 2
	case "visits":
		return 3
	default:
		return 0
	}
}
