package main

import (
	"embed"
	"io/fs"
	"log"
	"net/http"
	"os"

	"layoutguard/internal/mockapi"
)

//go:embed all:web
var webAssets embed.FS

func main() {
	addr := os.Getenv("ADDR")
	if addr == "" {
		addr = ":8080"
	}

	staticFS, err := fs.Sub(webAssets, "web/static")
	if err != nil {
		log.Fatalf("static assets: %v", err)
	}

	mux := http.NewServeMux()
	mux.Handle("/healthz", mockapi.Handler())
	mux.Handle("/api/", mockapi.Handler())
	mux.Handle("/", http.FileServer(http.FS(staticFS)))

	log.Printf("layout guard server listening on %s", addr)
	if err := http.ListenAndServe(addr, mux); err != nil {
		log.Fatalf("server error: %v", err)
	}
}
