package main

import (
	"flag"
	"log"
	"net/http"
	"time"

	"offlinequeue/internal/mockbackend"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:18044", "Mock server listen address")
	seedDemo := flag.Bool("seed-demo", true, "Seed version-conflict record and one-time timeout")
	timeoutDelayMS := flag.Int("timeout-delay-ms", 40, "Injected timeout delay in milliseconds")
	flag.Parse()

	server := mockbackend.New()
	if *seedDemo {
		mockbackend.SeedDemoData(server)
		if *timeoutDelayMS != 40 {
			server.ArmTimeoutOnce("op-demo-timeout-edit", time.Duration(*timeoutDelayMS)*time.Millisecond)
		}
	}
	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           server.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Printf("offline-change mock server listening on http://%s", *addr)
	log.Printf("replay endpoint: POST http://%s/changes/replay", *addr)
	log.Printf("timeout control: POST http://%s/control/timeout-once", *addr)
	if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
