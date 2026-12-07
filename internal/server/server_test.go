package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"slotfallback/internal/manager"
	"slotfallback/internal/simulator"
)

func newTestServer(t *testing.T) (*httptest.Server, *Server) {
	t.Helper()
	srv := New(t.TempDir(), 99)
	return httptest.NewServer(srv.Handler()), srv
}

func postJSON(t *testing.T, url string, body any) map[string]any {
	t.Helper()
	raw, _ := json.Marshal(body)
	resp, err := http.Post(url, "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status %d for %s", resp.StatusCode, url)
	}
	var out map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	return out
}

func snapshotFrom(t *testing.T, out map[string]any) manager.Snapshot {
	t.Helper()
	raw, _ := json.Marshal(out["snapshot"])
	var snap manager.Snapshot
	if err := json.Unmarshal(raw, &snap); err != nil {
		t.Fatal(err)
	}
	return snap
}

func TestAPIFullLifecycle(t *testing.T) {
	ts, _ := newTestServer(t)
	defer ts.Close()

	sim := simulator.New(1, 1000)
	entries := sim.EdgeCases(map[string]bool{
		"header": true, "banner": true, "content": true, "footer": true,
	})
	out := postJSON(t, ts.URL+"/api/entries", entries)
	snap := snapshotFrom(t, out)

	if len(snap.Skipped) < 2 {
		t.Fatalf("want empty + missing skipped, got %d", len(snap.Skipped))
	}
	if len(snap.ToRepair) != 1 {
		t.Fatalf("want 1 duplicate in repair, got %d", len(snap.ToRepair))
	}
	if snap.Active["header"].EntryID != entries[0].EntryID {
		t.Fatal("first header entry must remain the confirmed decision")
	}

	// Late replay keeps the final confirmation and lands in history.
	replayOut := postJSON(t, ts.URL+"/api/replay", entries[0])
	replaySnap := snapshotFrom(t, replayOut)
	if replaySnap.Active["header"].EntryID != entries[0].EntryID {
		t.Fatal("replay overwrote final confirmation")
	}
	replayed := 0
	for _, h := range replaySnap.History {
		if h.Status == manager.StatusReplayed {
			replayed++
		}
	}
	if replayed != 1 {
		t.Fatalf("want 1 replayed history item, got %d", replayed)
	}

	// Repair promotes the duplicated name.
	duplicateID := snap.ToRepair[0].EntryID
	resp, err := http.Post(ts.URL+"/api/repair/"+duplicateID, "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("repair status = %d", resp.StatusCode)
	}

	// Snapshot endpoint and both views stay synchronized with reasons.
	resp2, err := http.Get(ts.URL + "/api/snapshot")
	if err != nil {
		t.Fatal(err)
	}
	defer resp2.Body.Close()
	var final manager.Snapshot
	if err := json.NewDecoder(resp2.Body).Decode(&final); err != nil {
		t.Fatal(err)
	}
	if len(final.Views) != 2 || final.Views[0].Revision != final.Views[1].Revision {
		t.Fatal("views diverged")
	}
	for _, view := range final.Views {
		for _, sk := range view.Skipped {
			if sk.Reason == "" || sk.Source == "" {
				t.Fatalf("view %s lost skipped reason/source", view.Name)
			}
		}
	}
}

func TestSimulateEndpointReturnsContractFields(t *testing.T) {
	ts, _ := newTestServer(t)
	defer ts.Close()
	out := postJSON(t, ts.URL+"/api/simulate", map[string]int{"n": 3})
	rawEntries, ok := out["entries"].([]any)
	if !ok || len(rawEntries) != 3 {
		t.Fatalf("missing entries: %v", out)
	}
	first := rawEntries[0].(map[string]any)
	for _, field := range []string{"entry_id", "slot_name", "kind", "source", "at", "layer"} {
		if _, ok := first[field]; !ok {
			t.Fatalf("entry missing field %s", field)
		}
	}
}
