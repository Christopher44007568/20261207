package main

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/Christopher44007568/20261207/internal/stateapi"
)

func main() {
	address := env("ADDR", "127.0.0.1:8080")
	publicDir := env("PUBLIC_DIR", "public")
	listener, err := net.Listen("tcp", address)
	if err != nil {
		fmt.Fprintf(os.Stderr, "listen %s: %v\n", address, err)
		os.Exit(1)
	}

	api := stateapi.NewServer()
	mux := http.NewServeMux()
	mux.Handle("/api/", api)
	absolutePublic, _ := filepath.Abs(publicDir)
	sourceDir := filepath.Join(filepath.Dir(absolutePublic), "src")
	mux.Handle(
		"/src/",
		http.StripPrefix("/src/", http.FileServer(http.Dir(sourceDir))),
	)
	mux.Handle("/", http.FileServer(http.Dir(absolutePublic)))

	server := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}
	baseURL := "http://" + listener.Addr().String()
	fmt.Printf("LISTENING %s\n", baseURL)
	fmt.Fprintf(os.Stderr, "component-state server: %s\n", baseURL)

	shutdown, stop := signal.NotifyContext(
		context.Background(),
		os.Interrupt,
		syscall.SIGTERM,
	)
	defer stop()
	go func() {
		<-shutdown.Done()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(ctx)
	}()

	if err := server.Serve(listener); err != nil && err != http.ErrServerClosed {
		fmt.Fprintf(os.Stderr, "serve: %v\n", err)
		os.Exit(1)
	}
}

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
