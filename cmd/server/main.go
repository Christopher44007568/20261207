package main

import (
	"log"
	"net/http"
	"os"

	"offline-switcher/internal/offline"
)

func main() {
	mux := http.NewServeMux()
	offline.NewServer().Routes(mux)
	mux.Handle("/", http.FileServer(http.Dir("static")))

	addr := ":8080"
	if p := os.Getenv("PORT"); p != "" {
		addr = ":" + p
	}
	log.Printf("offline mode switcher listening on %s", addr)
	log.Fatal(http.ListenAndServe(addr, mux))
}
