// Command schedproxy is the local Go request proxy for the
// "多密度排期网格" (multi-density scheduling grid) test loop. It serves the
// zero-dependency browser UI and returns the fixed field set for the stage.
package main

import (
	"flag"
	"log"
	"net/http"
	"os"

	"schedgrid/internal/schedule"
)

func main() {
	addr := flag.String("addr", envOr("ADDR", "127.0.0.1:18013"), "listen address")
	webDir := flag.String("web", envOr("WEB_DIR", "web"), "static web directory")
	flag.Parse()

	proxy := schedule.NewProxy()
	mux := http.NewServeMux()
	mux.Handle("/api/", proxy.Handler())
	mux.Handle("/", http.FileServer(http.Dir(*webDir)))

	log.Printf("schedproxy listening on http://%s (web=%s)", *addr, *webDir)
	server := &http.Server{Addr: *addr, Handler: logRequests(mux)}
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		log.Printf("%s %s", r.Method, r.URL.RequestURI())
		next.ServeHTTP(w, r)
	})
}
