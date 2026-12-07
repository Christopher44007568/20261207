package main

import (
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"accessiblelist/internal/api"
)

func main() {
	addr := flag.String("addr", envOr("ADDR", "127.0.0.1:8080"), "HTTP listen address")
	webDir := flag.String("web", envOr("WEB_DIR", "web"), "static web directory")
	flag.Parse()

	handler := api.NewHandler(*webDir)
	server := &http.Server{
		Addr:              *addr,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Printf("accessible list listening on http://%s (web=%s)", *addr, filepath.Clean(*webDir))
	log.Fatal(server.ListenAndServe())
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
