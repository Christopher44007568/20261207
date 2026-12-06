package main

import "time"

// 批注状态机：active -> pending(待确认) / invalid(失效)。
// 已确认(confirmed)的决定进入历史，后续变更不得推翻。
const (
	StatusActive  = "active"
	StatusPending = "pending"
	StatusInvalid = "invalid"
)

// 失效/待确认原因
const (
	ReasonRangeSplit     = "range_split"     // 选区被拆分
	ReasonRangeMerged    = "range_merged"    // 选区被合并
	ReasonContentDeleted = "content_deleted" // 选区内容被删除
	ReasonAnchorLost     = "anchor_lost"     // 锚点与上下文均无法定位
	ReasonStaleResponse  = "stale_response"  // 并发冲突：旧响应转入历史
)

// Anchor 跨段落选区的起止锚点 + 上下文，用于文本修改后重新映射。
type Anchor struct {
	StartPara   int    `json:"startPara"`
	StartOffset int    `json:"startOffset"`
	EndPara     int    `json:"endPara"`
	EndOffset   int    `json:"endOffset"`
	StartPrefix string `json:"startPrefix"` // 起点前上下文
	StartQuote  string `json:"startQuote"`  // 起点处文本
	EndQuote    string `json:"endQuote"`    // 终点处文本
	EndSuffix   string `json:"endSuffix"`   // 终点后上下文
}

// TextRange 是批注在某个文档版本上解析出的实际范围。
type TextRange struct {
	StartPara   int `json:"startPara"`
	StartOffset int `json:"startOffset"`
	EndPara     int `json:"endPara"`
	EndOffset   int `json:"endOffset"`
}

// HistoryEntry 记录批注的一次状态变迁；已确认决定与旧响应都进入历史。
type HistoryEntry struct {
	At        time.Time `json:"at"`
	VersionID int       `json:"versionId"`
	Action    string    `json:"action"`
	Reason    string    `json:"reason,omitempty"`
	Detail    string    `json:"detail,omitempty"`
}

// Annotation 选区范围批注。
type Annotation struct {
	ID         string         `json:"id"`
	Comment    string         `json:"comment"`
	Anchor     Anchor         `json:"anchor"`
	Text       string         `json:"text"`      // 创建时选中的完整文本
	Fragments  []string       `json:"fragments"` // 按段落切分的选中文本
	Status     string         `json:"status"`
	Reason     string         `json:"reason,omitempty"`
	Ranges     []TextRange    `json:"ranges"` // 当前版本下的范围（拆分后可能多段）
	CopiedFrom string         `json:"copiedFrom,omitempty"`
	Confirmed  bool           `json:"confirmed"` // 已确认决定，后续变更不得推翻
	VersionID  int            `json:"versionId"` // 最后映射到的文档版本
	History    []HistoryEntry `json:"history"`
	CreatedAt  time.Time      `json:"createdAt"`
	CreatedBy  string         `json:"createdBy"`
}

// DocVersion 文档的一个不可变版本。
type DocVersion struct {
	ID         int       `json:"id"`
	Paragraphs []string  `json:"paragraphs"`
	CreatedAt  time.Time `json:"createdAt"`
	Source     string    `json:"source"` // 产生该版本的请求来源
}

// OpLogEntry 选区范围批注操作日志：可还原输入版本与出错位置。
type OpLogEntry struct {
	Seq       int       `json:"seq"`
	At        time.Time `json:"at"`
	ClientID  string    `json:"clientId"`
	Scenario  string    `json:"scenario"`
	Op        string    `json:"op"`
	VersionID int       `json:"versionId"` // 输入基于的文档版本
	AnnoID    string    `json:"annoId,omitempty"`
	Position  string    `json:"position,omitempty"` // 出错/作用位置
	OK        bool      `json:"ok"`
	Error     string    `json:"error,omitempty"`
	Detail    string    `json:"detail,omitempty"`
}
