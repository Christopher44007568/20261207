package proxy

import (
	"net/http"
	"strconv"
	"time"
)

// simulateDelay 处理 ?delay= 参数；返回 true 表示请求已被终止（客户端断开）。
func (s *Server) simulateDelay(w http.ResponseWriter, r *http.Request) bool {
	delay := s.cfg.DefaultDelay
	if raw := r.URL.Query().Get("delay"); raw != "" {
		if parsed, err := time.ParseDuration(raw); err == nil {
			delay = parsed
		}
	}
	if delay <= 0 {
		return false
	}
	w.Header().Set("X-Simulated-Delay-Ms", strconv.FormatInt(delay.Milliseconds(), 10))
	select {
	case <-time.After(delay):
		return false
	case <-r.Context().Done():
		http.Error(w, "client canceled", http.StatusServiceUnavailable)
		return true
	}
}
