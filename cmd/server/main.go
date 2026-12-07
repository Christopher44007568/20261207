package main

import (
	"context"
	"errors"
	"flag"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	longlist "longlist"
	"longlist/internal/catalog"
	"longlist/internal/server"
	"longlist/internal/slicesched"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:18053", "HTTP 监听地址")
	flag.Parse()

	cat := catalog.New()
	scheduler := slicesched.New(cat)
	api := server.New(cat, scheduler).Handler()
	staticFiles, err := fs.Sub(longlist.Web, "web")
	if err != nil {
		log.Fatalf("读取内嵌前端资源: %v", err)
	}
	fileServer := http.FileServer(http.FS(staticFiles))

	root := http.NewServeMux()
	root.Handle("/api/", api)
	root.Handle("/api", api)
	root.Handle("/healthz", api)
	root.Handle("/", cacheHeaders(fileServer))

	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           root,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-stop
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := httpServer.Shutdown(ctx); err != nil {
			log.Printf("服务关闭失败: %v", err)
		}
	}()

	log.Printf("长列表切片调度器监听 http://%s", *addr)
	if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("启动 HTTP 服务: %v", err)
	}
}

func cacheHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		next.ServeHTTP(w, r)
	})
}
