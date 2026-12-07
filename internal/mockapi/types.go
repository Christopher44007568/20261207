package mockapi

// FeedItem is the renderable payload served to the touch interaction layer.
type FeedItem struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Detail    string `json:"detail"`
	Owner     string `json:"owner"`
	Order     int    `json:"order"`
	UpdatedAt string `json:"updatedAt"`
}

// FeedResponse wraps a list payload with explicit state so clients never have
// to guess whether an empty array means "no data" or "request failed".
type FeedResponse struct {
	OK       bool       `json:"ok"`
	Owner    string     `json:"owner"`
	Source   string     `json:"source"`
	Duration int        `json:"durationMs"`
	Items    []FeedItem `json:"items"`
	Error    *ErrorBody `json:"error,omitempty"`
}

// ErrorBody carries structured failure information. The client must render an
// error state with retry affordance instead of showing an empty list.
type ErrorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// ActionResponse is returned by the long-press / drag action endpoints. It
// echoes the owner token so the client can verify ownership before applying a
// late result.
type ActionResponse struct {
	OK        bool       `json:"ok"`
	Action    string     `json:"action"`
	Owner     string     `json:"owner"`
	AppliedAt string     `json:"appliedAt"`
	Item      *FeedItem  `json:"item,omitempty"`
	FromOrder int        `json:"fromOrder,omitempty"`
	ToOrder   int        `json:"toOrder,omitempty"`
	Error     *ErrorBody `json:"error,omitempty"`
}
