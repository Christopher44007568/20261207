package offlinepack

import (
	"context"
	"reflect"
	"strings"
	"testing"
)

func TestReorderChangesExportOrderButPreservesVersionReferences(t *testing.T) {
	engine := newSeededEngine(t)
	before := engine.OfflineReviewMock()
	refsBefore := make(map[string][]Reference, len(before.ReferenceGraph))
	for instructionID, refs := range before.ReferenceGraph {
		refsBefore[instructionID] = append([]Reference(nil), refs...)
	}

	originalOrder := append([]string(nil), engine.State().Queue.Order...)
	reversed := append([]string(nil), originalOrder...)
	for i, j := 0, len(reversed)-1; i < j; i, j = i+1, j-1 {
		reversed[i], reversed[j] = reversed[j], reversed[i]
	}
	if err := engine.Reorder(reversed); err != nil {
		t.Fatalf("Reorder: %v", err)
	}

	state := engine.State()
	if !reflect.DeepEqual(state.Queue.Order, reversed) {
		t.Fatalf("queue order = %v, want %v", state.Queue.Order, reversed)
	}
	for instructionID, want := range refsBefore {
		got := state.Instructions[instructionID].References
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("references changed for %s:\ngot  %#v\nwant %#v", instructionID, got, want)
		}
		for _, ref := range got {
			if ref.Version <= 0 {
				t.Fatalf("reference for %s lost version: %#v", instructionID, ref)
			}
		}
	}

	result, err := engine.Export(context.Background())
	if err != nil {
		t.Fatalf("Export after reorder: %v", err)
	}
	manifest := readZipManifest(t, buildArtifactAbs(t, engine, result.ArtifactPath))
	if len(manifest.Items) != 3 {
		t.Fatalf("included items = %d, want 3 healthy items: %+v", len(manifest.Items), manifest.Items)
	}
	wantOrder := []string{"qi-id", "qi-contract", "qi-request"}
	for i, wantID := range wantOrder {
		if manifest.Items[i].QueueItemID != wantID {
			t.Fatalf("manifest item %d = %s, want %s (order must follow reordered queue)", i, manifest.Items[i].QueueItemID, wantID)
		}
	}
	if manifest.Items[0].Position != 4 || manifest.Items[1].Position != 5 || manifest.Items[2].Position != 6 {
		t.Fatalf("positions = %d,%d,%d; want 4,5,6 from reversed queue",
			manifest.Items[0].Position, manifest.Items[1].Position, manifest.Items[2].Position)
	}

	keys := map[string]int{}
	contractUsedBy := map[string]bool{}
	for _, ref := range manifest.References {
		keys[ref.Key]++
		if ref.Key == "att-contract@v1" {
			for _, usedBy := range ref.UsedBy {
				contractUsedBy[usedBy] = true
			}
		}
	}
	for key, count := range keys {
		if count != 1 {
			t.Fatalf("reference %s appears %d times in deduped manifest", key, count)
		}
	}
	if !contractUsedBy["ins-request"] || !contractUsedBy["ins-contract"] {
		t.Fatalf("shared contract reference usedBy = %v, want both instructions", contractUsedBy)
	}
	for _, key := range []string{"att-pending@v1", "att-expired@v1", "att-evidence@v1"} {
		if _, ok := keys[key]; ok {
			t.Fatalf("non-completed/failed reference %s must not be in completion package", key)
		}
	}

	names := zipFileNames(t, buildArtifactAbs(t, engine, result.ArtifactPath))
	for _, name := range names {
		if strings.Contains(name, "att-pending") || strings.Contains(name, "att-expired") || strings.Contains(name, "att-evidence") {
			t.Fatalf("excluded material file found in zip: %s", name)
		}
	}
}
