package main

import (
	"flag"
	"log"
	"net/http"
	"time"

	"github.com/local/multitab-audit/internal/api"
	"github.com/local/multitab-audit/internal/service"
	"github.com/local/multitab-audit/internal/store"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "listen address")
	stateFile := flag.String("state", "data/state.json", "path to the JSON state snapshot (empty = memory only)")
	offlineTimeout := flag.Duration("offline-timeout", 90*time.Second, "heartbeat age after which a window is considered offline")
	flag.Parse()

	st, err := store.New(*stateFile)
	if err != nil {
		log.Fatalf("open state: %v", err)
	}
	svc := service.New(st)
	server := api.NewServer(svc, st)

	if *offlineTimeout > 0 {
		go func() {
			ticker := time.NewTicker(*offlineTimeout / 2)
			defer ticker.Stop()
			for range ticker.C {
				if ids := svc.SweepOffline(*offlineTimeout); len(ids) > 0 {
					log.Printf("windows marked offline: %v", ids)
				}
			}
		}()
	}

	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           server.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	log.Printf("multi-window classification auditor listening on %s (state=%s)", *addr, *stateFile)
	if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
