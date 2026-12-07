package main

import (
	"log"
	"net/http"
	"os"

	"dsdswitch"
	"dsdswitch/internal/content"
	"dsdswitch/internal/server"
)

func main() {
	handler, err := server.New(content.New(), dsdswitch.WebFS())
	if err != nil {
		log.Fatal(err)
	}

	addr := os.Getenv("ADDR")
	if addr == "" {
		addr = ":8080"
	}
	log.Printf("content service listening on %s", addr)
	if err := http.ListenAndServe(addr, handler); err != nil {
		log.Fatal(err)
	}
}
