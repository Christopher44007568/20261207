package main

import (
	"flag"
	"log"
	"net/http"
	"time"

	"themedev/internal/server"
)

func main() {
	addr := flag.String("addr", ":8080", "HTTP listen address")
	flag.Parse()

	srv := &http.Server{
		Addr:              *addr,
		Handler:           server.New(server.NewStore()),
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Printf("Shadow DOM theme part editor listening on http://%s", *addr)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
