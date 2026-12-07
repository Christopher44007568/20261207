// Command tableguard runs the 大表格滚动性能守卫 Go test endpoint and serves
// the virtualized table demo web assets.
package main

import (
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"

	"tableguard/internal/guard"
	"tableguard/internal/server"
	"tableguard/web"
)

func main() {
	defaultAddr := os.Getenv("TABLEGUARD_ADDR")
	if defaultAddr == "" {
		defaultAddr = ":18055"
	}
	addr := flag.String("addr", defaultAddr, "HTTP listen address")
	stateDir := flag.String("state-dir", ".tableguard-state", "directory for the durable task staging store")
	flag.Parse()

	taskStore, err := guard.NewFileTaskStore(filepath.Join(*stateDir, "tasks.json"))
	if err != nil {
		log.Fatalf("open task store: %v", err)
	}

	recorder := guard.NewRecorder()
	engine := guard.NewEngine(recorder, taskStore)
	registry := guard.NewScenarioRegistry()
	player := guard.NewScriptPlayer(registry)
	application := server.New(engine, player, registry, web.FS)

	log.Printf("大表格滚动性能守卫 test endpoint on http://%s (task store: %s)", *addr, filepath.Join(*stateDir, "tasks.json"))
	httpServer := &http.Server{Addr: *addr, Handler: application.Handler()}
	if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("server: %v", err)
	}
}
