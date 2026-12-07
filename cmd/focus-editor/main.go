// Command focus-editor serves the focus outline theme editor, the normal
// consumer page and the Go mock focus-round API from one embedded binary.
package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"focusoutline/internal/server"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:18009", "listen address (host:port)")
	flag.Parse()

	app, err := server.New()
	if err != nil {
		log.Fatalf("初始化服务失败: %v", err)
	}
	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           app.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)

	go func() {
		log.Printf("焦点轮廓主题编辑器已启动: http://%s/", *addr)
		log.Printf("普通页面（仅已发布主题）: http://%s/normal", *addr)
		log.Printf("焦点轮 mock API: http://%s/api/focus-rounds", *addr)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("HTTP 服务失败: %v", err)
		}
	}()

	<-stop
	log.Printf("收到退出信号，正在关闭…")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := httpServer.Shutdown(ctx); err != nil {
		log.Printf("优雅关闭超时: %v", err)
	}
	log.Printf("已停止")
}
