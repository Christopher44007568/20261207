package offline

// Module describes one page module and whether it is degraded while offline.
type Module struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	External   bool   `json:"external"`
	Available  bool   `json:"available"`
	Degraded   bool   `json:"degraded"`
	DegradeTip string `json:"degradeTip,omitempty"`
}

// PageSample is the payload returned by the page-sample stub. Its content is
// driven solely by the offline toggle field.
type PageSample struct {
	Offline   bool     `json:"offline"`
	Banner    string   `json:"banner"`
	Modules   []Module `json:"modules"`
	Degraded  []string `json:"degraded"`
	Available []string `json:"available"`
}

var moduleCatalog = []Module{
	{ID: "drafts", Title: "本地草稿", External: false},
	{ID: "history", Title: "历史记录", External: false},
	{ID: "views", Title: "双视图同步", External: false},
	{ID: "feed", Title: "外部资讯流", External: true},
	{ID: "search", Title: "云端搜索", External: true},
}

// BuildPageSample returns the page sample for the given offline toggle value.
// Offline mode pauses external-dependency modules while keeping local modules
// runnable, and reports the degraded scope for the UI to mark.
func BuildPageSample(offline bool) PageSample {
	sample := PageSample{Offline: offline}
	for _, m := range moduleCatalog {
		mod := m
		mod.Available = true
		if offline && mod.External {
			mod.Available = false
			mod.Degraded = true
			mod.DegradeTip = "离线模式：外部依赖已暂停"
		}
		if mod.Degraded {
			sample.Degraded = append(sample.Degraded, mod.ID)
		} else {
			sample.Available = append(sample.Available, mod.ID)
		}
		sample.Modules = append(sample.Modules, mod)
	}
	if offline {
		sample.Banner = "离线模式已开启：外部依赖功能已暂停，本地模块可继续使用"
	}
	return sample
}
