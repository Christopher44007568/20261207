// Command layout-regressor 启动“布局稳定性回归器”本地联调服务：
// Go 请求处理器负责场景目录、异步区块下发、并发结果分别下发与证据存储，
// 同时托管 web 界面与 src 核心模块。
package main

import (
	"context"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"layoutregression/internal/server"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8057", "监听地址")
	webDir := flag.String("web", "web", "web 静态目录")
	srcDir := flag.String("src", "", "前端 ESM 模块目录（默认 <web>/../src）")
	dataDir := flag.String("data", ".data/evidence", "历史证据目录")
	flag.Parse()

	if *srcDir == "" {
		*srcDir = filepath.Join(*webDir, "..", "src")
	}
	if _, err := os.Stat(filepath.Join(*webDir, "index.html")); err != nil {
		log.Printf("警告：未在 %s 找到 index.html，请用 -web 指定仓库 web 目录", *webDir)
	}

	srv, err := server.New(server.Config{Addr: *addr, WebDir: *webDir, SrcDir: *srcDir, DataDir: *dataDir})
	if err != nil {
		log.Fatalf("初始化服务器失败: %v", err)
	}

	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	go func() {
		log.Printf("布局稳定性回归器已启动: http://%s/", *addr)
		if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("HTTP 服务失败: %v", err)
		}
	}()
	<-stop
	log.Println("收到退出信号，正在关闭…")
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(ctx)
}
