package main

import (
	"flag"
	"log"
	"net/http"
	"time"

	"downloadqueue/internal/proxy"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "监听地址")
	mockDir := flag.String("mock-dir", "testdata", "mock 数据目录")
	staticDir := flag.String("static-dir", "web", "前端静态目录（留空禁用）")
	upstream := flag.String("upstream", "", "可选上游地址，用于 /proxy 转发")
	flakyFirstN := flag.Int("flaky-first-n", 2, "同一 flaky key 的前 N 次请求返回 500")
	delay := flag.Duration("delay", 0, "所有响应附加的固定延迟")
	flag.Parse()

	cfg := proxy.Config{
		Addr:         *addr,
		MockDir:      *mockDir,
		StaticDir:    *staticDir,
		Upstream:     *upstream,
		FlakyFirstN:  *flakyFirstN,
		DefaultDelay: *delay,
	}
	server := &http.Server{
		Addr:              *addr,
		Handler:           proxy.NewServer(cfg).Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	log.Printf("download-queue proxy %s listening on http://%s", proxy.Version, *addr)
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
