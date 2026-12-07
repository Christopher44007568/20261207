package main

import (
	"flag"
	"log"
	"net/http"
	"time"

	"framebudget/internal/simulator"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8092", "监听地址")
	staticDir := flag.String("static-dir", "static", "前端静态目录（留空仅提供 API）")
	flag.Parse()

	sim := simulator.New()
	server := &http.Server{
		Addr:              *addr,
		Handler:           sim.Handler(*staticDir),
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Printf("渲染帧预算分析器监听 http://%s", *addr)
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
