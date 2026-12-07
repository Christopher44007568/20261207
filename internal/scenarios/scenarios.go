// Package scenarios 定义布局稳定性回归的三个内置场景与锁定的字体/素材版本。
// 场景元数据同时驱动前端场景切换、Go 并发分发的冲突归因与 README 对照。
package scenarios

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"path/filepath"
)

// Asset 是场景依赖的一个锁定素材。
type Asset struct {
	Key     string `json:"key"`
	Kind    string `json:"kind"` // font | image | endpoint
	Name    string `json:"name"`
	Version string `json:"version"`
	Path    string `json:"path"` // 站点 URL 路径或端点
	File    string `json:"-"`    // 相对 web 目录的磁盘路径（用于计算哈希）
	SHA256  string `json:"sha256,omitempty"`
	Bytes   int64  `json:"bytes,omitempty"`
}

// TrackedElement 是场景中被追踪元素的目录信息。
type TrackedElement struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// Scenario 是一个可切换、可重跑的回归场景。
type Scenario struct {
	ID               string           `json:"id"`
	Title            string           `json:"title"`
	Short            string           `json:"short"`
	CauseCode        string           `json:"causeCode"`
	CauseTag         string           `json:"causeTag"`
	Description      string           `json:"description"`
	Mutation         string           `json:"mutation"`
	TriggerID        string           `json:"triggerId,omitempty"`
	DefaultThreshold float64          `json:"defaultThresholdPx"`
	Assets           []Asset          `json:"assets"`
	TrackedElements  []TrackedElement `json:"trackedElements"`
}

// AsyncBlockHTML 是异步区块场景由 Go 请求处理器下发的片段。
// 前端通过 GET /api/scenarios/async-block/block 获取并注入，
// 因此“异步区块出现”这一动作真实经过 Go 处理器。
const AsyncBlockHTML = `<div class="lr-async-panel" data-lr-id="async-panel" data-lr-label="异步推荐面板">
  <div class="lr-async-head"><span class="lr-async-dot"></span><span data-lr-id="async-source" data-lr-label="异步来源">served by Go handler · /api/scenarios/async-block/block</span></div>
  <h3 class="lr-text" data-lr-id="async-title" data-lr-label="异步标题">Recommended updates arrive late</h3>
  <p class="lr-text" data-lr-id="async-body" data-lr-label="异步正文">This block is fetched concurrently by the local Go request handler after a short delay. Its insertion pushes the footer and downstream elements downward.</p>
  <div class="lr-async-rows">
    <span class="lr-async-row lr-text" data-lr-id="async-row-1" data-lr-label="异步行一">Release notes · layout tokens pinned</span>
    <span class="lr-async-row lr-text" data-lr-id="async-row-2" data-lr-label="异步行二">Same font and asset versions on every rerun</span>
  </div>
</div>`

// All 返回全部场景（顺序即并发下发的建议顺序）。
func All() []Scenario {
	return []Scenario{
		{
			ID:               "font-replacement",
			Title:            "字体替换",
			Short:            "LR Base Sans → LR Alt Serif",
			CauseCode:        "FONT_METRICS",
			CauseTag:         "字体度量变化",
			Description:      "基线快照使用锁定的 DejaVu Sans 2.37；变更后整页文本切换到 DejaVu Serif 2.37，字宽与换行变化推动标题、卡片与页脚下移，旧版徽标同时被隐藏。",
			Mutation:         "stage.classList.add('lr-font-alt')，并隐藏 legacy-badge",
			TriggerID:        "page-title",
			DefaultThreshold: 2,
			Assets: []Asset{
				{Key: "font:lr-base", Kind: "font", Name: "DejaVu Sans", Version: "2.37", Path: "/assets/fonts/DejaVuSans.ttf", File: filepath.Join("assets", "fonts", "DejaVuSans.ttf")},
				{Key: "font:lr-base-bold", Kind: "font", Name: "DejaVu Sans Bold", Version: "2.37", Path: "/assets/fonts/DejaVuSans-Bold.ttf", File: filepath.Join("assets", "fonts", "DejaVuSans-Bold.ttf")},
				{Key: "font:lr-alt", Kind: "font", Name: "DejaVu Serif", Version: "2.37", Path: "/assets/fonts/DejaVuSerif.ttf", File: filepath.Join("assets", "fonts", "DejaVuSerif.ttf")},
				{Key: "font:lr-alt-bold", Kind: "font", Name: "DejaVu Serif Bold", Version: "2.37", Path: "/assets/fonts/DejaVuSerif-Bold.ttf", File: filepath.Join("assets", "fonts", "DejaVuSerif-Bold.ttf")},
			},
			TrackedElements: []TrackedElement{
				{ID: "page-title", Label: "页面标题"}, {ID: "lead", Label: "导语"},
				{ID: "article-title", Label: "章节标题"}, {ID: "legacy-badge", Label: "旧版徽标（变更后隐藏）"},
				{ID: "font-lab", Label: "字体度量实验室"}, {ID: "font-lab-sample", Label: "固定宽度换行样本"},
				{ID: "card-1", Label: "卡片一"}, {ID: "card-2", Label: "卡片二"}, {ID: "card-3", Label: "卡片三"},
				{ID: "page-footer", Label: "页脚"}, {ID: "hidden-debug", Label: "隐藏调试面板（始终隐藏）"},
			},
		},
		{
			ID:               "image-insertion",
			Title:            "图像插入",
			Short:            "hero-insert-v1.png 进入文档流",
			CauseCode:        "IMAGE_INSERTION",
			CauseTag:         "素材插入挤占布局",
			Description:      "基线图文槽位只有骨架占位；变更时插入固定版本的 hero-insert-v1.png（640×260，宽度自适应），骨架被隐藏，后续卡片网格与页脚整体下移。",
			Mutation:         "插入 img[data-lr-id=fig-insert] 并隐藏 img-skeleton",
			TriggerID:        "fig-insert",
			DefaultThreshold: 2,
			Assets: []Asset{
				{Key: "image:hero", Kind: "image", Name: "hero-insert-v1.png", Version: "1.0.0", Path: "/assets/img/hero-insert-v1.png", File: filepath.Join("assets", "img", "hero-insert-v1.png")},
			},
			TrackedElements: []TrackedElement{
				{ID: "article-title", Label: "章节标题"}, {ID: "article-body", Label: "正文"},
				{ID: "image-slot", Label: "图像槽位"}, {ID: "img-skeleton", Label: "图片骨架（插入后隐藏）"},
				{ID: "fig-insert", Label: "插入的主图（新增）"},
				{ID: "card-grid", Label: "卡片网格"}, {ID: "card-1", Label: "卡片一"}, {ID: "page-footer", Label: "页脚"},
			},
		},
		{
			ID:               "async-block",
			Title:            "异步区块出现",
			Short:            "Go 处理器延迟下发推荐面板",
			CauseCode:        "ASYNC_BLOCK_APPEAR",
			CauseTag:         "异步内容到达",
			Description:      "基线只有异步骨架；运行时浏览器请求 Go 处理器 /api/scenarios/async-block/block，延迟后返回面板片段并注入，骨架隐藏，页脚下移。",
			Mutation:         "fetch 异步片段 → 注入 async-slot → 隐藏 async-skeleton",
			TriggerID:        "async-panel",
			DefaultThreshold: 2,
			Assets: []Asset{
				{Key: "endpoint:async-block", Kind: "endpoint", Name: "AsyncBlock Fragment", Version: "async-block-v1", Path: "/api/scenarios/async-block/block"},
			},
			TrackedElements: []TrackedElement{
				{ID: "async-skeleton", Label: "异步骨架（内容到达后隐藏）"},
				{ID: "async-panel", Label: "异步推荐面板（新增）"},
				{ID: "async-title", Label: "异步标题"}, {ID: "async-body", Label: "异步正文"},
				{ID: "async-row-1", Label: "异步行一"}, {ID: "async-row-2", Label: "异步行二"},
				{ID: "page-footer", Label: "页脚"},
			},
		},
	}
}

// Get 按 ID 返回场景。
func Get(id string) (Scenario, bool) {
	for _, s := range All() {
		if s.ID == id {
			return s, true
		}
	}
	return Scenario{}, false
}

// Manifest 把场景资产转换成快照使用的版本清单，并尽量计算磁盘文件 sha256。
func Manifest(s Scenario, webDir string) map[string]map[string]any {
	out := map[string]map[string]any{}
	for _, a := range s.Assets {
		entry := map[string]any{
			"kind": a.Kind, "name": a.Name, "version": a.Version, "path": a.Path,
		}
		if a.File != "" && webDir != "" {
			if sum, size, err := hashFile(filepath.Join(webDir, a.File)); err == nil {
				a.SHA256 = sum
				a.Bytes = size
				entry["sha256"] = sum
				entry["bytes"] = size
			}
		}
		out[a.Key] = entry
	}
	return out
}

func hashFile(path string) (string, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	h := sha256.New()
	size, err := io.Copy(h, f)
	if err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), size, nil
}
