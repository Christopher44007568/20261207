// Command arbserver runs the local database read/write arbitration service
// and serves the IndexedDB arbitration panel static assets.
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

	"localarbiter/internal/arbapi"
)

func main() {
	addr := flag.String("addr", envOr("ARB_ADDR", "127.0.0.1:18047"), "listen address")
	webDir := flag.String("web", envOr("ARB_WEB", "web"), "directory containing the panel static files")
	flag.Parse()

	svc := arbapi.NewService()
	handler := arbapi.NewServer(svc, *webDir)

	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
	}

	go func() {
		log.Printf("localdb arbitration service listening on http://%s (static: %s)", *addr, *webDir)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("server error: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := httpServer.Shutdown(ctx); err != nil {
		log.Printf("graceful shutdown failed: %v", err)
	}
	log.Println("server stopped")
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
