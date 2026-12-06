// Command snapreader runs the local CSS scroll-snap editor stub.
package main

import (
	"flag"
	"log"
	"net/http"

	"snapreader/internal/server"
)

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	flag.Parse()
	handler, err := server.New()
	if err != nil {
		log.Fatalf("build server: %v", err)
	}
	log.Printf("snap reader stub listening on http://%s", *addr)
	if err := http.ListenAndServe(*addr, handler); err != nil {
		log.Fatal(err)
	}
}
