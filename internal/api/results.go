package api

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"accessiblelist/internal/sample"
)

func buildResponse(options queryOptions) Response {
	items := sample.Items()
	if options.HasSelected {
		for index := range items {
			items[index].Selected = options.Selected[items[index].ID]
		}
	}

	items = filterItems(items, options)
	sortItems(items, options.Echo.Sort, options.Echo.Direction)

	groups := groupBoundaries(items)
	selectedCount := 0
	for _, item := range items {
		if item.Selected {
			selectedCount++
		}
	}

	focus := findFocus(items, options.Echo.Focus)
	announcement := Announcement{
		Groups: groups,
	}
	announcement.ResultText = fmt.Sprintf("结果 %d 项", len(items))
	announcement.SelectText = fmt.Sprintf("已选择 %d 项", selectedCount)
	announcement.GroupText = groupText(groups)
	announcement.Summary = summaryText(len(items), selectedCount, focus, options.Echo.Cancelled)

	response := Response{
		Stage:         "accessible-sort-announcement",
		Query:         options.Echo,
		Results:       items,
		ResultCount:   len(items),
		SelectedCount: selectedCount,
		Groups:        groups,
		Focus:         focus,
		Announcement:  announcement,
	}
	response.SampleToken = sampleToken(response)
	return response
}

func filterItems(items []sample.Item, options queryOptions) []sample.Item {
	search := strings.ToLower(options.Echo.Search)
	filtered := make([]sample.Item, 0, len(items))
	for _, item := range items {
		if options.Filter == "selected" && !item.Selected {
			continue
		}
		if options.Filter != "all" && options.Filter != "selected" && item.Status != options.Filter {
			continue
		}
		if search != "" {
			haystack := strings.ToLower(item.Title + " " + item.Status + " " + item.Group)
			if !strings.Contains(haystack, search) {
				continue
			}
		}
		filtered = append(filtered, item)
	}
	return filtered
}

func sortItems(items []sample.Item, key, direction string) {
	sort.SliceStable(items, func(i, j int) bool {
		comparison := 0
		switch key {
		case "title":
			comparison = strings.Compare(strings.ToLower(items[i].Title), strings.ToLower(items[j].Title))
		case "status":
			comparison = strings.Compare(items[i].Status, items[j].Status)
		case "updated":
			comparison = strings.Compare(items[i].Updated, items[j].Updated)
		}
		if comparison == 0 {
			comparison = items[i].Rank - items[j].Rank
		}
		if direction == "desc" {
			return comparison > 0
		}
		return comparison < 0
	})
}

func groupBoundaries(items []sample.Item) []GroupBoundary {
	groups := make([]GroupBoundary, 0)
	for index, item := range items {
		if len(groups) == 0 || groups[len(groups)-1].Key != item.Group {
			groups = append(groups, GroupBoundary{
				Key:   item.Group,
				Label: item.Group + " 组",
				Start: index + 1,
				End:   index + 1,
				Count: 1,
			})
			continue
		}
		last := &groups[len(groups)-1]
		last.End = index + 1
		last.Count++
	}
	return groups
}

func groupText(groups []GroupBoundary) string {
	if len(groups) == 0 {
		return "无分组"
	}
	parts := make([]string, 0, len(groups))
	for _, group := range groups {
		parts = append(parts, fmt.Sprintf("%s：第 %d–%d 项，共 %d 项", group.Label, group.Start, group.End, group.Count))
	}
	return strings.Join(parts, "；")
}

func findFocus(items []sample.Item, id string) *Focus {
	if id == "" {
		return nil
	}
	for index, item := range items {
		if item.ID != id {
			continue
		}
		return &Focus{
			ID:       item.ID,
			Title:    item.Title,
			Index:    index,
			Position: index + 1,
			Total:    len(items),
			Label:    fmt.Sprintf("第 %d 项，共 %d 项：%s", index+1, len(items), item.Title),
		}
	}
	return nil
}

func summaryText(count, selected int, focus *Focus, cancelled bool) string {
	prefix := "排序完成"
	if cancelled {
		prefix = "已取消排序，恢复原顺序"
	}
	summary := fmt.Sprintf("%s，共 %d 项，已选择 %d 项。", prefix, count, selected)
	if focus == nil {
		return summary + "当前没有可播报的焦点。"
	}
	return summary + "当前焦点：" + focus.Label + "。"
}

func sampleToken(response Response) string {
	payload := struct {
		Query         QueryEcho       `json:"query"`
		Results       []sample.Item   `json:"results"`
		ResultCount   int             `json:"resultCount"`
		SelectedCount int             `json:"selectedCount"`
		Groups        []GroupBoundary `json:"groups"`
		Focus         *Focus          `json:"focus"`
	}{
		Query:         response.Query,
		Results:       response.Results,
		ResultCount:   response.ResultCount,
		SelectedCount: response.SelectedCount,
		Groups:        response.Groups,
		Focus:         response.Focus,
	}
	encoded, _ := json.Marshal(payload)
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:])
}
