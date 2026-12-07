package offlinepack

import (
	"context"
	"testing"
)

func TestRepeatedPackagingKeepsUniqueReferencesAndPhysicalFiles(t *testing.T) {
	engine := newSeededEngine(t)
	for run := 1; run <= 2; run++ {
		result, err := engine.Export(context.Background())
		if err != nil {
			t.Fatalf("export run %d: %v", run, err)
		}
		manifest := readZipManifest(t, buildArtifactAbs(t, engine, result.ArtifactPath))
		seen := map[string]int{}
		for _, ref := range manifest.References {
			seen[ref.Key]++
			if len(ref.UsedBy) != 1 && ref.Key != "att-contract@v1" {
				t.Fatalf("unexpected usedBy for %s: %v", ref.Key, ref.UsedBy)
			}
		}
		for key, count := range seen {
			if count != 1 {
				t.Fatalf("run %d: reference %s duplicated %d times", run, key, count)
			}
		}
		if seen["att-contract@v1"] != 1 {
			t.Fatalf("shared contract reference missing or duplicated: %v", seen)
		}
		names := zipFileNames(t, buildArtifactAbs(t, engine, result.ArtifactPath))
		physicalRefs := map[string]int{}
		for _, name := range names {
			if len(name) > len("materials/") && name[:len("materials/")] == "materials/" {
				physicalRefs[name]++
			}
		}
		for name, count := range physicalRefs {
			if count != 1 {
				t.Fatalf("physical material %s appears %d times in zip", name, count)
			}
		}
	}

	state := engine.State()
	if len(state.Builds) != 2 {
		t.Fatalf("build records = %d, want two repeated packaging runs", len(state.Builds))
	}
	if len(engine.Records()) < 12 {
		t.Fatalf("validation/export records should be retained across repeated runs: %d", len(engine.Records()))
	}
}
