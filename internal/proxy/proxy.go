package proxy

import (
	"errors"
	"io"
	"net/http"
	"net/url"
)

// handleProxy 转发 /proxy?url=<encoded> 到配置的上游或绝对 URL。
// 转发响应保留版本戳（由中间件统一写入），页面可比较不同来源版本。
func (s *Server) handleProxy(w http.ResponseWriter, r *http.Request) {
	if s.simulateDelay(w, r) {
		return
	}
	target, err := s.resolveTarget(r)
	if err != nil {
		http.Error(w, "invalid target url: "+err.Error(), http.StatusBadRequest)
		return
	}

	forwardReq, err := http.NewRequestWithContext(r.Context(), r.Method, target, r.Body)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	copyHeaders(forwardReq.Header, r.Header)
	forwardReq.Header.Set("X-Forwarded-By", Version)

	resp, err := http.DefaultClient.Do(forwardReq)
	if err != nil {
		http.Error(w, "upstream error: "+err.Error(), http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()

	copyHeaders(w.Header(), resp.Header)
	// 中间件写入的版本头保持不变，确保转发响应仍标明代理版本。
	w.Header().Set("X-Upstream-Status", resp.Status)
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, resp.Body)
}

func (s *Server) resolveTarget(r *http.Request) (string, error) {
	raw := r.URL.Query().Get("url")
	if raw == "" {
		return "", errors.New("missing url query parameter")
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return "", err
	}
	if parsed.IsAbs() {
		return parsed.String(), nil
	}
	base, err := url.Parse(s.cfg.Upstream)
	if err != nil {
		return "", err
	}
	if base == nil {
		return "", errors.New("no upstream configured")
	}
	return base.ResolveReference(parsed).String(), nil
}

func copyHeaders(dst, src http.Header) {
	for key, values := range src {
		// 跳过逐跳头与宿主相关头，避免污染转发请求。
		switch key {
		case "Connection", "Keep-Alive", "Transfer-Encoding", "Upgrade", "Host",
			HeaderProxyVersion, HeaderResponseVersion, HeaderRequestID:
			continue
		}
		for _, value := range values {
			dst.Add(key, value)
		}
	}
}
