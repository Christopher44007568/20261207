package main

import (
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"slotlayout/server"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "listen address")
	dataPath := flag.String("data", "data/layout.json", "layout persistence file")
	webDir := flag.String("web", "web", "static web directory")
	flaky := flag.Bool("flaky", false, "simulate a transient failure on the first orchestration attempt of each run")
	flag.Parse()

	store, err := server.OpenStore(*dataPath)
	if err != nil {
		log.Fatalf("open store: %v", err)
	}

	// Step function: with -flaky, the first attempt of the first step of each
	// run fails transiently so retry evidence is visible in /api/runs.
	var failedOnce map[string]bool
	step := func(slot *server.Slot, try int) error {
		if *flaky {
			if failedOnce == nil {
				failedOnce = map[string]bool{}
			}
			if !failedOnce[slot.ID] {
				failedOnce[slot.ID] = true
				return errors.New("simulated transient failure")
			}
		}
		return nil
	}
	orch := server.NewOrchestrator(store, step)
	api := server.NewAPI(store, orch)

	mux := http.NewServeMux()
	mux.Handle("/api/", api.Routes())
	mux.Handle("/", staticHandler(*webDir))

	abs, _ := filepath.Abs(*dataPath)
	log.Printf("layout editor on http://%s (data: %s)", *addr, abs)
	log.Fatal(http.ListenAndServe(*addr, mux))
}

func staticHandler(dir string) http.Handler {
	fs := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			clean := filepath.Clean(strings.TrimPrefix(r.URL.Path, "/"))
			if _, err := os.Stat(filepath.Join(dir, clean)); errors.Is(err, os.ErrNotExist) {
				http.NotFound(w, r)
				return
			}
		}
		fs.ServeHTTP(w, r)
	})
}
