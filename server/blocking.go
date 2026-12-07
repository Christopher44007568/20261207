package server

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/url"
	"time"
)

// ErrExternalNetworkBlocked 表示接口桩拦截了一次外网访问尝试。
var ErrExternalNetworkBlocked = errors.New("本地接口桩已阻断外网访问")

// BlockingClient 返回一个只能访问回环地址的 HTTP 客户端。
// 本地测试环境中桩服务与静态资源都在本机，任何指向外部主机的请求
// 在拨号阶段即被拒绝，而不是静默失败成空结果。
func BlockingClient() *http.Client {
	dialer := &net.Dialer{Timeout: 5 * time.Second}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			host, _, err := net.SplitHostPort(address)
			if err != nil {
				return nil, err
			}
			if !isLoopback(host) {
				return nil, ErrExternalNetworkBlocked
			}
			return dialer.DialContext(ctx, network, address)
		},
		Proxy:               nil,
		TLSHandshakeTimeout: 5 * time.Second,
	}
	return &http.Client{Transport: transport, Timeout: 10 * time.Second}
}

func isLoopback(host string) bool {
	ip := net.ParseIP(host)
	if ip != nil {
		return ip.IsLoopback()
	}
	// localhost 及其变体也视为本机。
	return host == "localhost" || host == "ip6-localhost" || host == "loopback"
}

// assertLocalURL 用于业务层防御：清单里若混入外网地址，直接判定失败，
// 由上层返回明确错误信息，避免把访问失败伪装成空列表。
func assertLocalURL(raw string) error {
	parsed, err := url.Parse(raw)
	if err != nil {
		return err
	}
	host := parsed.Hostname()
	if host == "" {
		return nil // 相对路径由本机 mux 处理
	}
	if !isLoopback(host) {
		return ErrExternalNetworkBlocked
	}
	return nil
}
