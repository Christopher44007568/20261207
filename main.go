// Command slot-debugger runs the local Go data service and serves the slot
// event bubble debugger web UI. It binds to loopback only by default so all
// data access stays on the local machine.
//
// Run:
//
//	go build -o slot-debugger . && ./slot-debugger
//	# open http://127.0.0.1:8080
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
	"path/filepath"
	"syscall"
	"time"

	"slot-bubble-debugger/internal/server"
	"slot-bubble-debugger/internal/store"
	"slot-bubble-debugger/web"
)

func main() {
	addr := flag.String("addr", resolveDefaultAddr(), "listen address (loopback by default)")
	dataDir := flag.String("data", envOr("SLOT_DEBUG_DATA", "./data"), "local data directory for tasks/imports")
	webDir := flag.String("web", "", "optional directory of web assets (defaults to embedded assets)")
	flag.Parse()

	st, err := store.Open(*dataDir)
	if err != nil {
		log.Fatalf("open store: %v", err)
	}

	var webFS fs.FS = web.Assets()
	if *webDir != "" {
		if _, err := os.Stat(filepath.Join(*webDir, "index.html")); err != nil {
			log.Fatalf("web directory %q missing index.html: %v", *webDir, err)
		}
		webFS = os.DirFS(*webDir)
		log.Printf("serving web assets from %s", *webDir)
	}

	srv := server.New(st, webFS, *addr)
	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	go func() {
		log.Printf("插槽事件冒泡调试器数据服务已启动: http://%s （数据目录 %s，仅本机访问）", *addr, *dataDir)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("listen: %v", err)
		}
	}()
	<-stop
	log.Printf("正在关闭服务…")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := httpServer.Shutdown(ctx); err != nil {
		log.Printf("shutdown error: %v", err)
	}
}

func resolveDefaultAddr() string {
	if a := os.Getenv("SLOT_DEBUG_ADDR"); a != "" {
		return a
	}
	if p := os.Getenv("PORT"); p != "" {
		return "127.0.0.1:" + p
	}
	return "127.0.0.1:8080"
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
