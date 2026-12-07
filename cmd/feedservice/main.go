package main

import (
	"flag"
	"log"

	"pullrefresh/internal/server"
)

func main() {
	addr := flag.String("addr", ":8080", "HTTP listen address")
	flag.Parse()

	if err := server.ListenAndServe(*addr); err != nil {
		log.Fatal(err)
	}
}
