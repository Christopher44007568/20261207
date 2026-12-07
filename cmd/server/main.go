package main

import (
	"flag"
	"log"
	"net/http"

	"selection-sync/server"
)

func main() {
	addr := flag.String("addr", ":8080", "HTTP listen address")
	staticDir := flag.String("static", "web", "directory of static web assets (empty disables file server)")
	flag.Parse()

	srv := server.New(*staticDir)
	log.Printf("broadcast-channel selection sync server listening on %s", *addr)
	if err := http.ListenAndServe(*addr, srv.Handler()); err != nil {
		log.Fatal(err)
	}
}
