package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"

	"offlinepack"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "export" {
		runExportCLI(os.Args[2:])
		return
	}
	runServerCLI(os.Args[1:])
}

func runServerCLI(args []string) {
	fs := flag.NewFlagSet("server", flag.ExitOnError)
	addr := fs.String("addr", "127.0.0.1:18042", "HTTP listen address")
	dataDir := fs.String("data-dir", "./offline-data", "local queue, material, history and export directory")
	seed := fs.Bool("seed", true, "seed structured offline-review mock data when empty")
	if err := fs.Parse(args); err != nil {
		log.Fatal(err)
	}
	engine, err := offlinepack.NewEngine(*dataDir)
	if err != nil {
		log.Fatalf("open queue store: %v", err)
	}
	if *seed {
		if err := offlinepack.SeedDemo(engine); err != nil {
			log.Fatalf("seed mock data: %v", err)
		}
	}
	server := offlinepack.NewServer(engine)
	if err := server.ListenAndServe(*addr); err != nil {
		log.Fatal(err)
	}
}

func runExportCLI(args []string) {
	fs := flag.NewFlagSet("export", flag.ExitOnError)
	dataDir := fs.String("data-dir", "./offline-data", "local data directory")
	seed := fs.Bool("seed", true, "seed mock data when empty")
	if err := fs.Parse(args); err != nil {
		log.Fatal(err)
	}
	engine, err := offlinepack.NewEngine(*dataDir)
	if err != nil {
		log.Fatalf("open queue store: %v", err)
	}
	if *seed {
		if err := offlinepack.SeedDemo(engine); err != nil {
			log.Fatalf("seed mock data: %v", err)
		}
	}
	result, err := engine.Export(context.Background())
	if err != nil {
		log.Fatalf("export failed: %v", err)
	}
	encoded, err := json.MarshalIndent(result, "", "  ")
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(string(encoded))
}
