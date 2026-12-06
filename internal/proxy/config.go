package proxy

import "time"

// Config 描述代理的运行参数。
type Config struct {
	// Addr 监听地址，例如 127.0.0.1:8080。
	Addr string
	// MockDir 本地 mock 数据目录；/mock/ 前缀的请求从这里读取。
	MockDir string
	// StaticDir 前端静态文件目录；为空则不托管页面。
	StaticDir string
	// Upstream 上游地址；/proxy?url= 请求转发到该来源。
	Upstream string
	// FlakyFirstN > 0 时，同一身份的前 N 次请求返回 500，用于验证失败重试。
	FlakyFirstN int
	// DefaultDelay 给每个响应附加的固定延迟，便于观察并发。
	DefaultDelay time.Duration
}
