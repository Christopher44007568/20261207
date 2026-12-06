package main

import (
	"flag"
	"log"
	"net/http"
	"os"
	"time"

	"multipanel/internal/server"
)

func main() {
	addr := flag.String("addr", envOr("ADDR", "127.0.0.1:8080"), "listen address")
	web := flag.String("web", envOr("WEB_DIR", "web"), "static web directory")
	flag.Parse()
	app := server.New(*web)
	httpServer := &http.Server{
		Addr: *addr, Handler: app.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Printf("multi-panel workspace listening on http://%s (web: %s)", *addr, *web)
	if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
