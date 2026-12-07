// Command keyannot 启动“键盘数据标注器”的 Go 接口桩与零依赖前端工作台。
// 桩只返回模拟的成功/失败响应，不触发任何真实提交。
package main

import (
	"flag"
	"log"
	"net/http"
	"time"

	"keyannot/internal/server"
	"keyannot/internal/stub"
	"keyannot/web"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:18007", "HTTP 监听地址")
	latencyMS := flag.Int("stub-latency-ms", 90, "桩单个提交的模拟延迟（毫秒）")
	mode := flag.String("stub-mode", string(stub.ModeMixed), "初始故障策略：mixed|fail-all|ok-all|custom")
	flag.Parse()

	cfg := stub.DefaultConfig()
	cfg.LatencyMS = *latencyMS
	cfg.Mode = stub.Mode(*mode)
	store := stub.NewStore(cfg)

	srv := &http.Server{
		Addr:              *addr,
		Handler:           server.New(store, web.Assets).Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	log.Printf("keyannot 键盘数据标注器（Go 接口桩）已启动：http://%s/  契约=%s  策略=%s",
		*addr, server.APIVersion, *mode)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("服务退出: %v", err)
	}
}
