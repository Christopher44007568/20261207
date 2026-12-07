package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"focusrelay/internal/simulator"
)

func cmdGenerate(args []string) error {
	fs := flag.NewFlagSet("generate", flag.ContinueOnError)
	seed := fs.Int64("seed", 20261207, "deterministic RNG seed")
	outDir := fs.String("out", "testdata/scenarios", "output directory")
	if err := fs.Parse(args); err != nil {
		return err
	}
	sc := simulator.Generate(*seed)
	fileName := sc.ID + ".json"
	path := filepath.Join(*outDir, fileName)
	if err := writeJSON(path, sc); err != nil {
		return err
	}

	manifestPath := filepath.Join(*outDir, "manifest.json")
	manifest := simulator.Manifest{}
	if data, err := os.ReadFile(manifestPath); err == nil {
		_ = json.Unmarshal(data, &manifest)
	}
	manifest.GeneratedAt = time.Now().UTC().Format(time.RFC3339)
	entry := simulator.ManifestEntry{
		ID:       sc.ID,
		File:     fileName,
		Seed:     sc.Seed,
		Checksum: sc.Checksum,
		Steps:    len(sc.Steps),
	}
	replaced := false
	for i := range manifest.Scenarios {
		if manifest.Scenarios[i].ID == entry.ID {
			manifest.Scenarios[i] = entry
			replaced = true
		}
	}
	if !replaced {
		manifest.Scenarios = append(manifest.Scenarios, entry)
	}
	if err := writeJSON(manifestPath, manifest); err != nil {
		return err
	}
	fmt.Printf("generated %s (%d steps, checksum %s)\n", path, len(sc.Steps), sc.Checksum)
	return nil
}

func cmdReplay(args []string) error {
	fs := flag.NewFlagSet("replay", flag.ContinueOnError)
	file := fs.String("file", "", "recorded scenario JSON (required)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *file == "" {
		return fmt.Errorf("-file is required")
	}
	recorded := simulator.Scenario{}
	if err := readJSON(*file, &recorded); err != nil {
		return err
	}
	stable, regenerated := simulator.Replay(recorded)
	fmt.Printf("replay %s: stable=%t recorded=%s regenerated=%s\n",
		recorded.ID, stable, recorded.Checksum, regenerated.Checksum)
	if !stable {
		os.Exit(1)
	}
	return nil
}

func cmdRetry(args []string) error {
	fs := flag.NewFlagSet("retry", flag.ContinueOnError)
	seed := fs.Int64("seed", 20261207, "deterministic RNG seed")
	attempts := fs.Int("attempts", 5, "local retry count")
	if err := fs.Parse(args); err != nil {
		return err
	}
	checksums := simulator.Retry(*seed, *attempts)
	unique := map[string]bool{}
	for _, sum := range checksums {
		unique[sum] = true
	}
	fmt.Printf("retry seed=%d attempts=%d unique_checksums=%d\n", *seed, *attempts, len(unique))
	for _, sum := range checksums {
		fmt.Println(" ", sum)
	}
	if len(unique) != 1 {
		os.Exit(1)
	}
	return nil
}

func cmdFilter(args []string) error {
	fs := flag.NewFlagSet("filter", flag.ContinueOnError)
	file := fs.String("file", "", "recorded scenario JSON (required)")
	ops := fs.String("ops", "", "comma-separated operations, e.g. filter,next_page")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *file == "" || *ops == "" {
		return fmt.Errorf("-file and -ops are required")
	}
	sc := simulator.Scenario{}
	if err := readJSON(*file, &sc); err != nil {
		return err
	}
	ranges := simulator.FilterSteps(sc, splitCSV(*ops))
	data, err := json.MarshalIndent(struct {
		ScenarioID string                `json:"scenarioId"`
		Checksum   string                `json:"checksum"`
		Ranges     []simulator.StepRange `json:"ranges"`
	}{ScenarioID: sc.ID, Checksum: sc.Checksum, Ranges: ranges}, "", "  ")
	if err != nil {
		return err
	}
	fmt.Println(string(data))
	return nil
}

func splitCSV(value string) []string {
	out := []string{}
	current := ""
	for _, r := range value {
		if r == ',' {
			if current != "" {
				out = append(out, current)
			}
			current = ""
			continue
		}
		current += string(r)
	}
	if current != "" {
		out = append(out, current)
	}
	return out
}
