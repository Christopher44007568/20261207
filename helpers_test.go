package offlinepack

import (
	"archive/zip"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func newSeededEngine(t *testing.T) *Engine {
	t.Helper()
	engine, err := NewEngine(t.TempDir())
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}
	if err := SeedDemo(engine); err != nil {
		t.Fatalf("SeedDemo: %v", err)
	}
	return engine
}

func readZipManifest(t *testing.T, zipPath string) Manifest {
	t.Helper()
	reader, err := zip.OpenReader(zipPath)
	if err != nil {
		t.Fatalf("open zip %s: %v", zipPath, err)
	}
	defer reader.Close()
	for _, file := range reader.File {
		if file.Name != "manifest.json" {
			continue
		}
		rc, err := file.Open()
		if err != nil {
			t.Fatalf("open manifest in zip: %v", err)
		}
		defer rc.Close()
		var manifest Manifest
		if err := json.NewDecoder(rc).Decode(&manifest); err != nil {
			t.Fatalf("decode manifest: %v", err)
		}
		return manifest
	}
	t.Fatal("manifest.json not found in zip")
	return Manifest{}
}

func zipFileNames(t *testing.T, zipPath string) []string {
	t.Helper()
	reader, err := zip.OpenReader(zipPath)
	if err != nil {
		t.Fatalf("open zip: %v", err)
	}
	defer reader.Close()
	names := make([]string, 0, len(reader.File))
	for _, file := range reader.File {
		names = append(names, file.Name)
	}
	return names
}

func assertFileExists(t *testing.T, path string) {
	t.Helper()
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("expected file to exist: %s: %v", path, err)
	}
}

func assertFileMissing(t *testing.T, path string) {
	t.Helper()
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("expected %s to be missing, stat error=%v", path, err)
	}
}

func latestRecordID(instructionID string, records []ValidationRecord) string {
	latest := ""
	for _, record := range records {
		if record.InstructionID == instructionID {
			latest = record.ID
		}
	}
	return latest
}

func buildArtifactAbs(t *testing.T, engine *Engine, rel string) string {
	t.Helper()
	if rel == "" {
		t.Fatal("empty artifact relative path")
	}
	return engine.MustResolve(filepath.FromSlash(rel))
}
