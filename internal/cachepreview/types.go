package cachepreview

// EntryKind 是缓存对象的四大分类。
type EntryKind string

const (
	KindDocument  EntryKind = "document"  // 离线文档
	KindThumbnail EntryKind = "thumbnail" // 缩略图
	KindLog       EntryKind = "log"       // 日志
	KindDraft     EntryKind = "draft"     // 草稿
)

// RebuildCost 描述对象被清理后重新生成/重新同步的成本等级。
type RebuildCost string

const (
	CostHigh   RebuildCost = "high"   // 需重新下载完整文档，流量/时间成本最高
	CostMedium RebuildCost = "medium" // 可由本地保留数据重新生成，但有明显开销
	CostLow    RebuildCost = "low"    // 自动重建，成本可忽略
)

// CurrentSchemaVersion 是缓存清理预览接口的当前结构版本。
const CurrentSchemaVersion = 2

// kindRebuildCost 是四大分类的默认重建成本。
var kindRebuildCost = map[EntryKind]RebuildCost{
	KindDocument:  CostHigh,
	KindThumbnail: CostMedium,
	KindLog:       CostLow,
	KindDraft:     CostLow,
}

// EntryStatus 是预览中每个清理项的明确状态。
type EntryStatus string

const (
	StatusEligible   EntryStatus = "eligible"    // 可被勾选清理
	StatusInUse      EntryStatus = "in_use"      // 对象仍被离线功能引用，不能清理
	StatusSharedKept EntryStatus = "shared_kept" // 共享对象仍有其他使用者，整项保留
	StatusSelected   EntryStatus = "selected"    // 已被用户勾选，等待执行
	StatusSharedCopy EntryStatus = "shared_copy" // 共享对象中仅有无人使用的副本可清理
)

// PreviewStatus 是整个预览/执行会话的明确状态。
type PreviewStatus string

const (
	PreviewReady      PreviewStatus = "ready"       // 预览已生成，可勾选
	PreviewStale      PreviewStatus = "stale"       // 页面已离开，后续响应不再生效
	PreviewExecuting  PreviewStatus = "executing"   // 清理执行中
	PreviewSucceeded  PreviewStatus = "succeeded"   // 执行成功并已提交
	PreviewFailed     PreviewStatus = "failed"      // 执行失败，原缓存索引已恢复
	PreviewRolledBack PreviewStatus = "rolled_back" // 失败后回滚完成
	PreviewImported   PreviewStatus = "imported"    // 由旧数据导入重建的预览
)

// CopyView 描述共享对象的一个物理副本及其使用状态。
type CopyView struct {
	ID        string      `json:"id"`
	SizeBytes int64       `json:"sizeBytes"`
	UsedBy    []string    `json:"usedBy,omitempty"`
	Status    EntryStatus `json:"status"`
}

// Entry 是一个被扫描到的离线缓存对象。
type Entry struct {
	ID             string      `json:"id"`
	Kind           EntryKind   `json:"kind"`
	SizeBytes      int64       `json:"sizeBytes"`
	SharedWith     []string    `json:"sharedWith,omitempty"`
	UsedBy         []string    `json:"usedBy,omitempty"`
	Copies         []CopyView  `json:"copies,omitempty"`
	OfflineFeature string      `json:"offlineFeature"`
	RebuildCost    RebuildCost `json:"rebuildCost"`
	Status         EntryStatus `json:"status"`
}

// CategorySummary 是按文档、缩略图、日志、草稿和重建成本汇总的结果。
type CategorySummary struct {
	Kind          EntryKind   `json:"kind"`
	RebuildCost   RebuildCost `json:"rebuildCost"`
	Count         int         `json:"count"`
	SizeBytes     int64       `json:"sizeBytes"`
	OfflineImpact []string    `json:"offlineImpact"`
}

// SelectionSummary 描述用户勾选后的空间收益与受影响功能。
type SelectionSummary struct {
	SelectedCount    int      `json:"selectedCount"`
	ReclaimableBytes int64    `json:"reclaimableBytes"`
	AffectedFeatures []string `json:"affectedFeatures"`
	BlockedIDs       []string `json:"blockedIds"`
	RemovableCopyIDs []string `json:"removableCopyIds,omitempty"`
}

// Preview 是缓存清理预览器消费的稳定接口结构。
type Preview struct {
	SchemaVersion    int               `json:"schemaVersion"`
	PreviewID        string            `json:"previewId"`
	Status           PreviewStatus     `json:"status"`
	GeneratedAt      string            `json:"generatedAt"`
	Entries          []Entry           `json:"entries"`
	Categories       []CategorySummary `json:"categories"`
	Selection        []string          `json:"selection"`
	SelectionSummary SelectionSummary  `json:"selectionSummary"`
}

// ExecutionReport 是执行清理后的结果报告。
type ExecutionReport struct {
	PreviewID  string        `json:"previewId"`
	Status     PreviewStatus `json:"status"`
	Reclaimed  int64         `json:"reclaimedBytes"`
	RemovedIDs []string      `json:"removedIds"`
	KeptIDs    []string      `json:"keptIds"`
	Failure    *FailureInfo  `json:"failure,omitempty"`
	RolledBack bool          `json:"rolledBack"`
}

// FailureInfo 描述失败原因及回滚情况。
type FailureInfo struct {
	FailedEntryID string `json:"failedEntryId"`
	Reason        string `json:"reason"`
	IndexRestored bool   `json:"indexRestored"`
}

// Session 是 HTTP GET 接口返回的预览会话与最近执行报告。
type Session struct {
	Preview Preview          `json:"Preview"`
	Report  *ExecutionReport `json:"Report,omitempty"`
}
