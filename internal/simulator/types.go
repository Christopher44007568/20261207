package simulator

// Phase 描述一帧在某个渲染阶段上的耗时（毫秒）。
// 指针为 nil 表示该阶段本次没有采样（缺失），与显式的 0ms 严格区分：
// 缺失样本不能按零耗时参与统计。
type Phase struct {
	Name string   `json:"name"`
	Cost *float64 `json:"cost"`
}

// Frame 是模拟器产出的单帧数据。
type Frame struct {
	Seq      int     `json:"seq"`
	At       int64   `json:"at"`
	Scenario string  `json:"scenario"`
	BudgetMs float64 `json:"budgetMs"`
	Phases   []Phase `json:"phases"`
}

// SampleResponse 是 /api/sample 的响应体。
// 同一 SessionID 内每次轮询返回新的一帧（Seq 递增），不会重复返回同一响应。
type SampleResponse struct {
	Status    string `json:"status"`
	SessionID string `json:"sessionId"`
	Seq       int    `json:"seq"`
	Frame     *Frame `json:"frame,omitempty"`
	Reason    string `json:"reason,omitempty"`
}

// StartResponse 是 /api/session 的响应体。
type StartResponse struct {
	Status    string `json:"status"`
	SessionID string `json:"sessionId"`
	Scenario  string `json:"scenario"`
}

// 渲染阶段定义，顺序即界面展示顺序。
var phaseNames = []string{"input", "script", "style", "layout", "paint", "composite"}

// 支持的交互场景。
var scenarios = []string{"drag", "scroll", "overlay"}

const frameBudgetMs = 16.7
