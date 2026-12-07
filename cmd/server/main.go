// Command server runs the slot fallback content demo and API.
package main

import (
	"flag"
	"log"
	"net/http"

	"slotfallback/internal/server"
)

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	webDir := flag.String("web", "web", "static web directory")
	seed := flag.Int64("seed", 20261207, "simulator seed for repeatable data")
	seedEdge := flag.Bool("seed-edge-cases", true, "load the fixed boundary batch at startup")
	flag.Parse()

	srv := server.New(*webDir, *seed)
	if *seedEdge {
		entries := srv.SeedEdgeCases()
		log.Printf("seeded %d boundary entries", len(entries))
	}

	log.Printf("slot fallback manager listening on %s", *addr)
	if err := http.ListenAndServe(*addr, srv.Handler()); err != nil {
		log.Fatal(err)
	}
}
