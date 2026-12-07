package main

import (
	"log"
	"net/http"
	"os"
)

// 多标签设置冲突协调 —— 本地联调数据模拟器。
// 用法：go run ./simulator 后访问 http://localhost:8077/
func main() {
	store := NewStore()
	hub := NewHub()
	srv := NewServer(store, hub)

	mux := http.NewServeMux()
	mux.HandleFunc("/api/preferences", srv.handlePreferences)
	mux.HandleFunc("/api/preferences/fields/", srv.handleField)
	mux.HandleFunc("/api/history", srv.handleHistory)
	mux.HandleFunc("/api/conflicts/complete", srv.handleSeal)
	mux.HandleFunc("/api/samples/empty", srv.handleSamples)
	mux.Handle("/api/events", hub)
	webDir := "web"
	if _, err := os.Stat(webDir); os.IsNotExist(err) {
		webDir = "../web" // 允许从 simulator/ 目录内启动
	}
	mux.Handle("/", http.FileServer(http.Dir(webDir)))

	addr := ":8077"
	log.Printf("prefsim listening on http://localhost%s", addr)
	log.Fatal(http.ListenAndServe(addr, mux))
}
