package main

import (
	"flag"
	"log"
	"net/http"
	"os"

	"hcdiff/internal/server"
	"hcdiff/internal/store"
)

func main() {
	addr := flag.String("addr", ":8080", "HTTP listen address")
	webDir := flag.String("web", "web", "directory of static web assets")
	flag.Parse()

	if _, err := os.Stat(*webDir); err != nil {
		log.Printf("warning: web dir %q not accessible: %v", *webDir, err)
		*webDir = ""
	}

	st := store.New()
	srv := server.New(st, *webDir)

	log.Printf("high-contrast diff proxy listening on %s", *addr)
	if err := http.ListenAndServe(*addr, srv.Mux); err != nil {
		log.Fatal(err)
	}
}
