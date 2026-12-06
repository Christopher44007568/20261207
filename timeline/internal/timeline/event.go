package timeline

import "time"

// Event 是时间轴上的一个项目事件。ID 为跨更新稳定的业务 ID。
type Event struct {
	ID        string    `json:"id"`
	Title     string    `json:"title"`
	Owner     string    `json:"owner"`
	Kind      string    `json:"kind"`
	Status    string    `json:"status"`
	StartAt   time.Time `json:"startAt"`
	EndAt     time.Time `json:"endAt"`
	UpdatedAt time.Time `json:"updatedAt"`
	Detail    string    `json:"detail"`
}

// Window 表示一个半开时间区间 [Start, End)，使用 Unix 毫秒传输。
type Window struct {
	Start time.Time `json:"-"`
	End   time.Time `json:"-"`
}

// Query 描述一次时间轴视口查询。
type Query struct {
	WindowStart int64    `json:"windowStart"`
	WindowEnd   int64    `json:"windowEnd"`
	Kinds       []string `json:"kinds"`
	Statuses    []string `json:"statuses"`
	Owner       string   `json:"owner"`
}

// VisibleEvent 是服务输出的约定字段，附带视口裁剪关系。
type VisibleEvent struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Owner       string `json:"owner"`
	Kind        string `json:"kind"`
	Status      string `json:"status"`
	StartAt     int64  `json:"startAt"`
	EndAt       int64  `json:"endAt"`
	UpdatedAt   int64  `json:"updatedAt"`
	Clipped     bool   `json:"clipped"`
	ClippedSide string `json:"clippedSide,omitempty"` // "left" | "right" | "both" | ""
}

// ViewportResponse 是“横向时间轴视口管理”的约定响应。
type ViewportResponse struct {
	WindowStart   int64          `json:"windowStart"`
	WindowEnd     int64          `json:"windowEnd"`
	DefaultStart  int64          `json:"defaultStart"`
	DefaultEnd    int64          `json:"defaultEnd"`
	VisibleEvents []VisibleEvent `json:"visibleEvents"`
	OrderedIDs    []string       `json:"orderedIds"`
	TotalMatched  int            `json:"totalMatched"`
	Revision      int64          `json:"revision"`
}
