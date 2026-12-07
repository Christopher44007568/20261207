package main

import (
	"flag"
	"log"
	"net/http"

	"github.com/local/record-threeway-merge/internal/api"
	"github.com/local/record-threeway-merge/internal/engine"
	"github.com/local/record-threeway-merge/internal/store"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "listen address")
	stateFile := flag.String("state", "data/state.json", "JSON state snapshot path (empty = memory only)")
	flag.Parse()

	st, err := store.New(*stateFile)
	if err != nil {
		log.Fatalf("open state: %v", err)
	}
	eng := engine.New(st)
	server := api.NewServer(eng)

	httpServer := &http.Server{Addr: *addr, Handler: server.Handler()}
	log.Printf("three-way merge API listening on %s", *addr)
	if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("serve: %v", err)
	}
}
