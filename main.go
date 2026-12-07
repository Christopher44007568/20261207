package main

import (
	"flag"
	"log"
	"net/http"
	"os"

	"touchlab/internal/mockapi"
)

func main() {
	addr := flag.String("addr", envOr("ADDR", "127.0.0.1:8080"), "listen address")
	webDir := flag.String("web", envOr("WEB_DIR", "web"), "static frontend directory")
	flag.Parse()

	store := mockapi.NewStore()
	api := mockapi.NewHandler(store)

	mux := http.NewServeMux()
	mux.Handle("/api/", api.Routes())
	mux.Handle("/", http.FileServer(http.Dir(*webDir)))

	log.Printf("touchlab listening on http://%s (web dir: %s)", *addr, *webDir)
	if err := http.ListenAndServe(*addr, mux); err != nil {
		log.Fatal(err)
	}
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
