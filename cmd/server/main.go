package main

import (
	"flag"
	"log"
	"net/http"
	"time"

	"lifecycle-cleaner/server"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "listen address")
	webDir := flag.String("web", "web", "directory with static assets")
	flag.Parse()

	hub := server.NewHub()
	api := server.NewHandler(hub)

	mux := http.NewServeMux()
	mux.Handle("/api/", api)
	mux.Handle("/", http.FileServer(http.Dir(*webDir)))

	srv := &http.Server{
		Addr:              *addr,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Printf("lifecycle-cleaner demo listening on http://%s (web dir: %s)", *addr, *webDir)
	log.Fatal(srv.ListenAndServe())
}
