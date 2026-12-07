package server

import (
	"fmt"
	"net/http"
	"time"
)

// Source 是清单中的单个图片来源记录。
type Source struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	URL      string `json:"url"`
	Kind     string `json:"kind"`
	MIMEType string `json:"mimeType,omitempty"`
	// WantStatus > 0 时该来源由本地桩返回对应错误，用于稳定复现失败/重试。
	WantStatus int `json:"-"`
}

// Manifest 对应 /api/manifest 的响应。
type Manifest struct {
	BatchID     string    `json:"batchId"`
	GeneratedAt time.Time `json:"generatedAt"`
	Sources     []Source  `json:"sources"`
}

type imageSpec struct {
	name   string
	width  int
	height int
	seed   int
}

// batchImageSpecs 是各批次图片的唯一生效定义，清单与图片处理器共用，
// 保证 /api/manifest 与 /images/ 下实际字节完全对应。
var batchImageSpecs = map[string][]imageSpec{
	"alpha": {
		{name: "alpha-山脉", width: 320, height: 200, seed: 11},
		{name: "alpha-湖泊", width: 240, height: 240, seed: 23},
		{name: "alpha-城镇", width: 480, height: 270, seed: 37},
	},
	"beta": {
		{name: "beta-森林", width: 300, height: 300, seed: 51},
		{name: "beta-海岸", width: 512, height: 192, seed: 67},
	},
}

// buildManifest 构造两个批次的确定性清单。
// 每个批次都包含成功来源和一个固定失败来源，保证“失败不能显示成空列表”
// 以及“失败重试只处理目标图片”可以在本地完整验证。
func buildManifest(batchID string, generatedAt time.Time) (Manifest, error) {
	list, ok := batchImageSpecs[batchID]
	if !ok {
		return Manifest{}, fmt.Errorf("未知批次 %q", batchID)
	}

	sources := make([]Source, 0, len(list)+1)
	for index, item := range list {
		sourceID := fmt.Sprintf("%s-%d", batchID, index)
		sources = append(sources, Source{
			ID:       sourceID,
			Name:     item.name,
			URL:      fmt.Sprintf("/images/%s.png", sourceID),
			Kind:     "local-generated",
			MIMEType: "image/png",
		})
	}

	// 固定失败来源：桩返回 500，前端应显示失败徽标与错误信息，并允许单项重试。
	sources = append(sources, Source{
		ID:         batchID + "-broken",
		Name:       batchID + "-损坏来源",
		URL:        fmt.Sprintf("/images/%s-broken.png", batchID),
		Kind:       "local-failing",
		MIMEType:   "image/png",
		WantStatus: http.StatusInternalServerError,
	})

	return Manifest{
		BatchID:     batchID,
		GeneratedAt: generatedAt,
		Sources:     sources,
	}, nil
}
