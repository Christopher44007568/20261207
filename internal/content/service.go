package content

import (
	"net/http"
)

// Sample is the demo payload consumed by the content component in both
// declarative Shadow DOM and script-mounted modes.
type Sample struct {
	ID       string   `json:"id"`
	Title    string   `json:"title"`
	Body     string   `json:"body"`
	Choices  []string `json:"choices"`
	DraftKey string   `json:"draftKey"`
}

// Identity records the caller identity attached to the incoming request.
// The service never mints a new identity: every value is copied from the
// request so the original requester can be audited end to end.
type Identity struct {
	RequestID string `json:"requestId"`
	UserID    string `json:"userId"`
	SessionID string `json:"sessionId"`
	UserAgent string `json:"userAgent"`
}

// Payload wraps the sample together with the preserved identity.
type Payload struct {
	Mode     string   `json:"mode"`
	Source   string   `json:"source"`
	Identity Identity `json:"identity"`
	Sample   Sample   `json:"sample"`
}

// Service produces sample data for declarative and script modes.
type Service struct {
	sample Sample
}

func New() *Service {
	return &Service{
		sample: Sample{
			ID:       "sample-001",
			Title:    "可恢复的内容卡片",
			Body:     "同一份数据在声明式 Shadow DOM 与脚本挂载间复用，切换不会重复渲染，草稿始终保留。",
			Choices:  []string{"方案 A", "方案 B", "方案 C"},
			DraftKey: "content-card:sample-001",
		},
	}
}

// IdentityFromRequest preserves the request identity headers instead of
// generating new identifiers.
func IdentityFromRequest(r *http.Request) Identity {
	return Identity{
		RequestID: firstHeader(r, "X-Request-Id", "X-Correlation-Id"),
		UserID:    r.Header.Get("X-User-Id"),
		SessionID: r.Header.Get("X-Session-Id"),
		UserAgent: r.UserAgent(),
	}
}

// JSONPayload builds the payload served by the JSON data endpoint.
func (s *Service) JSONPayload(r *http.Request) Payload {
	return Payload{
		Mode:     "script",
		Source:   "/api/content",
		Identity: IdentityFromRequest(r),
		Sample:   s.sample,
	}
}

// DeclarativePayload builds the payload embedded in the declarative
// Shadow DOM fallback fragment.
func (s *Service) DeclarativePayload(r *http.Request) Payload {
	return Payload{
		Mode:     "declarative",
		Source:   "/api/content/declarative",
		Identity: IdentityFromRequest(r),
		Sample:   s.sample,
	}
}

func firstHeader(r *http.Request, keys ...string) string {
	for _, key := range keys {
		if value := r.Header.Get(key); value != "" {
			return value
		}
	}
	return ""
}
