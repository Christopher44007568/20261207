package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"time"
)

// loadHandler simulates a slow upstream resource. It honours the request
// context so client-side aborts (pause/cancel) stop the work immediately.
func loadHandler(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	kind := q.Get("kind")
	name := q.Get("name")
	latency, _ := strconv.Atoi(q.Get("latency"))
	if latency < 0 {
		latency = 0
	}
	if latency > 30000 {
		latency = 30000
	}

	select {
	case <-time.After(time.Duration(latency) * time.Millisecond):
	case <-r.Context().Done():
		// Client went away (paused / cancelled); nothing to write.
		return
	}

	if q.Get("fail") == "1" {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusServiceUnavailable)
		json.NewEncoder(w).Encode(map[string]string{
			"reason": fmt.Sprintf("upstream timeout after %dms while fetching %s %q (simulated)", latency, kind, name),
		})
		return
	}

	switch kind {
	case "script":
		w.Header().Set("Content-Type", "application/javascript")
		fmt.Fprintf(w, "// %s loaded at %s\nwindow.__loaded = window.__loaded || [];\nwindow.__loaded.push(%q);\n",
			name, time.Now().Format(time.RFC3339), name)
	case "image":
		w.Header().Set("Content-Type", "image/svg+xml")
		fmt.Fprintf(w, `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90">`+
			`<rect width="160" height="90" fill="#3b82f6"/>`+
			`<text x="80" y="48" fill="#fff" font-size="14" text-anchor="middle">%s</text></svg>`, name)
	case "font":
		w.Header().Set("Content-Type", "font/woff2")
		w.Write([]byte("wOF2-simulated-font-" + name))
	default:
		http.Error(w, `{"reason":"unknown kind"}`, http.StatusBadRequest)
	}
}

func main() {
	addr := flag.String("addr", ":8090", "listen address")
	flag.Parse()

	mux := http.NewServeMux()
	mux.HandleFunc("/api/load", loadHandler)
	mux.Handle("/", http.FileServer(http.Dir("static")))

	log.Printf("resource priority panel on http://localhost%s", *addr)
	log.Fatal(http.ListenAndServe(*addr, mux))
}
