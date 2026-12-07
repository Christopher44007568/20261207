// Command phase-server serves read-only animation phase/checkpoint samples and
// the static web demo. It stores nothing between requests.
package main

import (
	"flag"
	"log"
	"net/http"

	"github.com/example/phasecoordinator/server"
)

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	webDir := flag.String("web", "web", "static demo directory (empty disables file serving)")
	rootDir := flag.String("root", ".", "repository root serving /src modules (empty disables)")
	flag.Parse()

	handler := server.NewHandler(*webDir, *rootDir)
	log.Printf("phase-server listening on %s (stateless, drafts are not stored)", *addr)
	if err := http.ListenAndServe(*addr, handler); err != nil {
		log.Fatal(err)
	}
}
