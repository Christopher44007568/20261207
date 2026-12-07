package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net/http"
	"os/signal"
	"syscall"
	"time"

	"offlinequeue/internal/backend"
	"offlinequeue/internal/httpapi"
	"offlinequeue/internal/mockbackend"
	"offlinequeue/internal/queue"
	"offlinequeue/internal/store"
	"offlinequeue/web"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:18043", "HTTP listen address")
	dataDir := flag.String("data-dir", "data", "Durable queue state directory")
	mockURL := flag.String("mock-url", "", "Optional standalone mock server base URL; empty uses embedded mock")
	seed := flag.Bool("seed", true, "Install deterministic demo queue")
	worker := flag.Bool("worker", false, "Start background queue worker")
	flag.Parse()

	dataStore, err := store.New(*dataDir)
	if err != nil {
		log.Fatalf("open store: %v", err)
	}

	var mockHandler http.Handler
	replayBackend := buildBackend(*mockURL, &mockHandler)

	engine, err := queue.New(dataStore, replayBackend,
		queue.WithCallTimeout(2*time.Second),
		queue.WithTransientRetries(1),
	)
	if err != nil {
		log.Fatalf("create queue engine: %v", err)
	}
	if *seed {
		if err := queue.SeedDemo(engine); err != nil {
			log.Fatalf("seed demo queue: %v", err)
		}
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if *worker {
		go engine.StartWorker(ctx, time.Second)
	}

	server := &http.Server{
		Addr:              *addr,
		Handler:           httpapi.NewServer(engine, web.FS, mockHandler).Handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}
	go func() {
		log.Printf("offline-change-queue listening on http://%s", *addr)
		log.Printf("queue state: %s", dataStore.StatePath())
		log.Printf("audit log: %s", dataStore.AuditPath())
		if *mockURL != "" {
			log.Printf("mock backend: %s", *mockURL)
		} else {
			log.Printf("mock backend embedded at /mock/")
		}
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("server: %v", err)
		}
	}()

	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		log.Printf("graceful shutdown failed: %v", err)
	}
}

func buildBackend(mockURL string, mockHandler *http.Handler) backend.Backend {
	if mockURL != "" {
		return mockbackend.NewClient(mockURL)
	}
	mockServer := mockbackend.New()
	mockbackend.SeedDemoData(mockServer)
	*mockHandler = mockServer.Handler()
	return mockServer
}
