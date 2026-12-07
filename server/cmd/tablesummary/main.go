// Command tablesummary serves boundary-controlled table data for the
// screen-reader table summary client.
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"tablesummary/internal/api"
	"tablesummary/internal/table"
)

func main() {
	rowCount := envInt("TABLE_ROWS", 1000)
	addr := ":" + strconv.Itoa(envInt("PORT", 8080))
	staticRoot := os.Getenv("STATIC_ROOT")

	store := table.New(rowCount)
	server := &http.Server{
		Addr:              addr,
		Handler:           api.New(store, staticRoot).Handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}

	serverErrors := make(chan error, 1)
	go func() {
		log.Printf("table summary service listening on %s (%d rows)", addr, rowCount)
		serverErrors <- server.ListenAndServe()
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)

	select {
	case err := <-serverErrors:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("server failed: %v", err)
		}
	case sig := <-stop:
		log.Printf("received %s, draining in-flight requests", sig)
	}

	// Graceful shutdown gives in-flight summary requests time to finish so
	// no client is handed a truncated, partial answer.
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := server.Shutdown(ctx); err != nil {
		log.Printf("graceful shutdown failed: %v", err)
		if closeErr := server.Close(); closeErr != nil {
			log.Printf("forced close failed: %v", closeErr)
		}
	}
	log.Print("service stopped cleanly")
}

func envInt(key string, fallback int) int {
	raw := os.Getenv(key)
	if raw == "" {
		return fallback
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value <= 0 {
		return fallback
	}
	return value
}
