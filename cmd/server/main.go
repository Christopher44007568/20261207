// Command server runs the intersection-observer reading budget API and the
// browser UI.
package main

import (
	"flag"
	"log"
	"net/http"
	"os"

	"readingbudget/internal/server"
	"readingbudget/internal/store"
)

func main() {
	addr := flag.String("addr", envOr("ADDR", ":8080"), "listen address")
	webDir := flag.String("web", envOr("WEB_DIR", "web"), "directory containing index.html")
	flag.Parse()

	srv := server.New(store.New(), *webDir)
	log.Printf("reading budgeter listening on %s (web dir %q)", *addr, *webDir)
	if err := http.ListenAndServe(*addr, srv.Mux); err != nil {
		log.Fatal(err)
	}
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
