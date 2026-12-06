package proxy

// Version 标明代理自身版本；每个响应都会写入响应头，供页面比较来源版本。
const Version = "dq-proxy/1.0.0"

// 响应头名称：页面依据它读取本次响应版本。
const (
	HeaderProxyVersion    = "X-Proxy-Version"
	HeaderResponseVersion = "X-Response-Version"
	HeaderRequestID       = "X-Request-Id"
)
