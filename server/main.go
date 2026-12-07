// Command server hosts the pointer-lock panorama viewer and a small data
// service. The data service can emit failure responses on demand so the
// page can compare success vs. failure handling.
package main

import (
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"time"
)

type panoConfig struct {
	Status     string  `json:"status"`
	Image      string  `json:"image"`
	Yaw        float64 `json:"yaw"`
	Pitch      float64 `json:"pitch"`
	Speed      float64 `json:"speed"`
	SegmentCnt int     `json:"segments"`
	ServedAt   string  `json:"servedAt"`
}

type apiError struct {
	Status  string `json:"status"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// panoHandler serves the viewer configuration. The "fail" query parameter
// forces failure responses so the page can compare handling paths:
//
//	?fail=http    -> HTTP 503 with a JSON error body
//	?fail=biz     -> HTTP 200 but status:"error" business failure
//	?fail=garbage -> HTTP 200 with a non-JSON body
func panoHandler(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Query().Get("fail") {
	case "http":
		writeJSON(w, http.StatusServiceUnavailable, apiError{
			Status: "error", Code: "UPSTREAM_DOWN",
			Message: "panorama data service unavailable",
		})
		return
	case "biz":
		writeJSON(w, http.StatusOK, apiError{
			Status: "error", Code: "PANO_NOT_READY",
			Message: "panorama config not ready",
		})
		return
	case "garbage":
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_, _ = w.Write([]byte("<<<not json>>>"))
		return
	}
	writeJSON(w, http.StatusOK, panoConfig{
		Status: "ok", Image: "/assets/pano.png",
		Yaw: 0, Pitch: 0, Speed: 1.0, SegmentCnt: 48,
		ServedAt: time.Now().UTC().Format(time.RFC3339),
	})
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "listen address")
	dir := flag.String("web", "web", "static web root")
	flag.Parse()

	mux := http.NewServeMux()
	mux.HandleFunc("/api/panorama", panoHandler)
	mux.Handle("/", http.FileServer(http.Dir(*dir)))

	log.Printf("panorama viewer listening on http://%s", *addr)
	log.Fatal(http.ListenAndServe(*addr, mux))
}
