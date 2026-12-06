package main

import (
	"log"
	"net/http"
	"os"

	"fluidlab/internal/server"
)

func main() {
	addr := envOr("ADDR", ":8080")
	webDir := envOr("WEB_DIR", "web")

	handler := server.New().Routes(webDir)
	log.Printf("fluid lab listening on %s (web: %s)", addr, webDir)
	if err := http.ListenAndServe(addr, handler); err != nil {
		log.Fatal(err)
	}
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
