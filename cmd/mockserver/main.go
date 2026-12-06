// Command mockserver is the local Go-built response service for the
// portrait/landscape exhibit-control test loop. It serves the static control
// page and returns a fixed set of version-differentiated sample payloads.
package main

import (
	"flag"
	"log"
	"net/http"

	"exhibitcontrol/internal/mockapi"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "listen address")
	webDir := flag.String("web", "web", "static web directory")
	flag.Parse()

	mux := http.NewServeMux()
	mux.Handle("/api/", mockapi.Handler())
	mux.Handle("/", http.FileServer(http.Dir(*webDir)))

	log.Printf("mockserver listening on http://%s (web=%s)", *addr, *webDir)
	if err := http.ListenAndServe(*addr, mux); err != nil {
		log.Fatal(err)
	}
}
