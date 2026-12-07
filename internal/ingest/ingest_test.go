package ingest

import (
	"strings"
	"testing"
)

const legacyBundle = `{
  "format": "slot-bubble-debug",
  "version": 1,
  "exportedAt": "2026-11-20T08:00:00Z",
  "taskId": "OLD-20261120-007",
  "scenario": "full-bubble",
  "event": {"type":"click","bubbles":true,"composed":true},
  "nodes": [
    {"id":"n0","type":"target","selector":"button#legacy-trigger","label":"触发按钮","tree":"light"},
    {"id":"n1","type":"slot","selector":"slot","label":"默认插槽"},
    {"id":"n2","type":"shadow-root","selector":"#shadow-root","label":"Shadow Root"},
    {"id":"n3","type":"host","selector":"slot-debug-host","label":"宿主元素"},
    {"id":"n4","type":"document","selector":"#document","label":"文档"}
  ],
  "listeners": [
    {"id":"L-slot","name":"插槽监听","node":"n1","phase":"bubble","order":1},
    {"id":"L-target","name":"目标监听","node":"n0","phase":"bubble","order":0},
    {"id":"L-host","name":"宿主监听","node":"n3","phase":"bubble","order":3}
  ],
  "trace": [
    {"seq":1,"listener":"L-target","phase":"bubble","node":"n0"},
    {"seq":2,"listener":"L-slot","phase":"bubble","node":"n1"},
    {"seq":3,"listener":"L-host","phase":"bubble","node":"n3"}
  ]
}`

func TestNormalizeLegacyV1(t *testing.T) {
	res, err := Normalize([]byte(legacyBundle))
	if err != nil {
		t.Fatal(err)
	}
	if res.SourceVersion != 1 || res.VersionCheck.From != 1 || res.VersionCheck.To != 2 {
		t.Fatalf("version check wrong: %+v", res.VersionCheck)
	}
	if !res.VersionCheck.Migrated || !res.VersionCheck.Compatible {
		t.Fatalf("expected migrated/compatible report: %+v", res.VersionCheck)
	}
	b := res.Bundle
	if intFromAny(b["schemaVersion"]) != 2 || b["source"] != "import" {
		t.Fatalf("v2 defaults wrong: %v", b)
	}
	if b["sourceTaskNo"] != "OLD-20261120-007" || b["scenarioId"] != "full-bubble" {
		t.Fatalf("field mapping wrong: %v", b)
	}
	order, ok := b["originalOrder"].([]any)
	if !ok || len(order) != 3 || order[0] != "L-target" || order[1] != "L-slot" || order[2] != "L-host" {
		t.Fatalf("originalOrder not sorted by legacy order: %v", b["originalOrder"])
	}
	path := b["path"].([]any)
	slot := path[1].(map[string]any)
	if slot["kind"] != "slot" || slot["landmark"] != true {
		t.Fatalf("slot node mapping wrong: %v", slot)
	}
	ls := b["listeners"].([]any)
	if len(ls) != 3 || ls[0].(map[string]any)["id"] != "L-target" {
		t.Fatalf("listeners should be sorted by legacy order: %v", ls)
	}
	var slotListener map[string]any
	for _, item := range ls {
		l := item.(map[string]any)
		if l["id"] == "L-slot" {
			slotListener = l
		}
	}
	if slotListener == nil || slotListener["nodeId"] != "n1" || intFromAny(slotListener["orderIndex"]) != 1 {
		t.Fatalf("slot listener mapping wrong: %v", slotListener)
	}
	tr := b["trace"].([]any)
	if tr[0].(map[string]any)["listenerId"] != "L-target" {
		t.Fatalf("trace mapping wrong: %v", tr[0])
	}
}

func TestNormalizeCurrentV2(t *testing.T) {
	v2 := `{"format":"slot-bubble-debug","schemaVersion":2,"path":[],"listeners":[],"originalOrder":[]}`
	res, err := Normalize([]byte(v2))
	if err != nil {
		t.Fatal(err)
	}
	if res.VersionCheck.Relation != "same" || res.VersionCheck.Migrated {
		t.Fatalf("v2 report wrong: %+v", res.VersionCheck)
	}
}

func TestNormalizeRejectsNewerAndBad(t *testing.T) {
	if _, err := Normalize([]byte(`{"format":"slot-bubble-debug","version":99}`)); err == nil ||
		!strings.Contains(err.Error(), "unsupported") {
		t.Fatalf("expected unsupported version error, got %v", err)
	}
	if _, err := Normalize([]byte(`not json`)); err == nil {
		t.Fatal("expected json error")
	}
	if _, err := Normalize([]byte(`{"format":"other","version":1}`)); err == nil {
		t.Fatal("expected format error")
	}
	if _, err := Normalize([]byte(`{"format":"slot-bubble-debug"}`)); err == nil {
		t.Fatal("expected missing version error")
	}
}

func TestNormalizeEnvelope(t *testing.T) {
	env := `{"bundle":` + legacyBundle + `}`
	res, err := Normalize([]byte(env))
	if err != nil {
		t.Fatal(err)
	}
	if res.SourceVersion != 1 {
		t.Fatalf("envelope not unwrapped: %+v", res)
	}
}
