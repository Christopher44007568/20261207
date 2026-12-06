package main

import (
	"log"
	"net/http"
	"os"

	"searchmerge/internal/merge"
)

func main() {
	addr := os.Getenv("SEARCHMERGE_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}
	srv := merge.NewServer(merge.NewEngine())
	log.Printf("searchmerge backend listening on %s (response version %s)", addr, merge.ResponseVersion)
	log.Fatal(http.ListenAndServe(addr, srv))
}
