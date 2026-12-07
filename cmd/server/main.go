package main

import (
	"log"
	"net/http"
	"os"
	"time"

	"readingmarker/internal/server"
)

func envOrDefault(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func main() {
	address := envOrDefault("ADDR", ":18016")
	webDirectory := envOrDefault("WEB_DIR", "web")
	stateFile := envOrDefault("STATE_FILE", ".runtime/state.json")

	application := server.New(webDirectory, stateFile)
	httpServer := &http.Server{
		Addr:              address,
		Handler:           application.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}

	log.Printf("reading completion marker listening on %s (web: %s, state: %s)", address, webDirectory, stateFile)
	if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
