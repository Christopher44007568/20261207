// Package ingest normalizes imported slot-event-bubble debug bundles.
// It performs the version comparison and the v1 -> v2 migration that the
// rerun gate relies on.
package ingest

import (
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"slot-bubble-debugger/internal/version"
)

const Format = "slot-bubble-debug"

// ErrUnsupportedVersion means the bundle is newer than the service understands.
var ErrUnsupportedVersion = errors.New("unsupported data version")

// ErrInvalidBundle means the payload is not a recognizable debug bundle.
var ErrInvalidBundle = errors.New("invalid debug bundle")

// Result is the normalized bundle plus the version comparison outcome.
type Result struct {
	Bundle        map[string]any `json:"bundle"`
	SourceVersion int            `json:"sourceVersion"`
	VersionCheck  version.Report `json:"versionCheck"`
}

// Normalize accepts a raw bundle JSON document (v1 legacy or v2 current),
// verifies its format and version, migrates legacy documents and returns the
// canonical v2 document together with the comparison report.
func Normalize(raw []byte) (*Result, error) {
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidBundle, err)
	}
	// Allow an envelope such as {"bundle": {...}}.
	if inner, ok := doc["bundle"].(map[string]any); ok && len(inner) > 0 {
		doc = inner
	}
	format, _ := doc["format"].(string)
	if format != "" && format != Format {
		return nil, fmt.Errorf("%w: format %q", ErrInvalidBundle, format)
	}
	sourceVersion, err := detectVersion(doc)
	if err != nil {
		return nil, err
	}
	check := version.Check(sourceVersion, version.Current, false)
	if sourceVersion > version.Current {
		check.Message = fmt.Sprintf("数据版本 v%d 新于服务支持的 v%d，已拒绝导入/重跑。", sourceVersion, version.Current)
		return nil, fmt.Errorf("%w: v%d", ErrUnsupportedVersion, sourceVersion)
	}
	if !check.Supported {
		return nil, fmt.Errorf("%w: v%d", ErrUnsupportedVersion, sourceVersion)
	}
	if sourceVersion == version.Legacy {
		doc = MigrateV1ToV2(doc)
		check = version.Check(sourceVersion, version.Current, true)
	} else {
		check = version.Check(sourceVersion, version.Current, false)
		ensureV2Defaults(doc)
	}
	doc["format"] = Format
	doc["schemaVersion"] = version.Current
	return &Result{Bundle: doc, SourceVersion: sourceVersion, VersionCheck: check}, nil
}

func detectVersion(doc map[string]any) (int, error) {
	switch v := doc["schemaVersion"].(type) {
	case float64:
		return int(v), nil
	case string:
		var n int
		if _, err := fmt.Sscanf(v, "%d", &n); err == nil && n > 0 {
			return n, nil
		}
	}
	switch v := doc["version"].(type) {
	case float64:
		return int(v), nil
	case string:
		var n int
		if _, err := fmt.Sscanf(v, "%d", &n); err == nil && n > 0 {
			return n, nil
		}
	}
	return 0, fmt.Errorf("%w: missing version", ErrInvalidBundle)
}

// MigrateV1ToV2 converts the legacy export shape (nodes/listeners/trace with
// short field names and a taskId) into the canonical v2 session shape.
func MigrateV1ToV2(old map[string]any) map[string]any {
	v2 := map[string]any{}
	for k, val := range old {
		// Fields renamed or restated below are handled explicitly.
		switch k {
		case "version", "nodes", "listeners", "trace", "taskId", "scenario":
			continue
		}
		v2[k] = val
	}
	v2["schemaVersion"] = version.Current
	v2["source"] = "import"
	v2["migratedFrom"] = version.Legacy
	if exported, ok := old["exportedAt"].(string); ok {
		v2["exportedAt"] = exported
	} else {
		v2["exportedAt"] = time.Now().UTC().Format(time.RFC3339)
	}
	if taskID, ok := old["taskId"].(string); ok && taskID != "" {
		v2["sourceTaskNo"] = taskID
	}
	if scenario, ok := old["scenario"].(string); ok && scenario != "" {
		v2["scenarioId"] = scenario
	} else {
		v2["scenarioId"] = "full-bubble"
	}

	path := make([]any, 0)
	if nodes, ok := old["nodes"].([]any); ok {
		for _, item := range nodes {
			n, _ := item.(map[string]any)
			if n == nil {
				continue
			}
			kind, _ := n["type"].(string)
			node := map[string]any{
				"id":       stringify(n["id"]),
				"kind":     kind,
				"label":    stringify(n["label"]),
				"selector": stringify(n["selector"]),
				"tree":     stringifyOr(n["tree"], defaultTree(kind)),
			}
			if kind == "slot" || kind == "shadow-root" || kind == "host" {
				node["landmark"] = true
			}
			path = append(path, node)
		}
	}
	v2["path"] = path

	type orderedListener struct {
		order int
		doc   map[string]any
	}
	rawListeners := make([]orderedListener, 0)
	originalOrder := make([]any, 0)
	if ls, ok := old["listeners"].([]any); ok {
		for _, item := range ls {
			l, _ := item.(map[string]any)
			if l == nil {
				continue
			}
			order := intFromAny(l["order"])
			rawListeners = append(rawListeners, orderedListener{order: order, doc: l})
		}
		// Stable sort by legacy registration order.
		for i := 0; i < len(rawListeners); i++ {
			for j := i + 1; j < len(rawListeners); j++ {
				if rawListeners[j].order < rawListeners[i].order {
					rawListeners[i], rawListeners[j] = rawListeners[j], rawListeners[i]
				}
			}
		}
		listeners := make([]any, 0, len(rawListeners))
		for _, ol := range rawListeners {
			l := ol.doc
			id := stringify(l["id"])
			listeners = append(listeners, map[string]any{
				"id":           id,
				"name":         stringify(l["name"]),
				"nodeId":       stringify(l["node"]),
				"phase":        stringifyOr(l["phase"], "bubble"),
				"orderIndex":   ol.order,
				"replayAction": "pass",
			})
			originalOrder = append(originalOrder, id)
		}
		v2["listeners"] = listeners
	}
	v2["originalOrder"] = originalOrder

	trace := make([]any, 0)
	if ts, ok := old["trace"].([]any); ok {
		for _, item := range ts {
			t, _ := item.(map[string]any)
			if t == nil {
				continue
			}
			trace = append(trace, map[string]any{
				"seq":         intFromAny(t["seq"]),
				"kind":        "business",
				"listenerId":  stringify(t["listener"]),
				"phase":       stringifyOr(t["phase"], "bubble"),
				"nodeId":      stringify(t["node"]),
				"targetLabel": stringify(t["target"]),
			})
		}
	}
	v2["trace"] = trace
	return v2
}

func ensureV2Defaults(doc map[string]any) {
	if _, ok := doc["schemaVersion"]; !ok {
		doc["schemaVersion"] = version.Current
	}
	if _, ok := doc["originalOrder"]; !ok {
		if ls, ok := doc["listeners"].([]any); ok {
			order := make([]any, 0, len(ls))
			for _, item := range ls {
				if l, ok := item.(map[string]any); ok {
					order = append(order, stringify(l["id"]))
				}
			}
			doc["originalOrder"] = order
		}
	}
}

func defaultTree(kind string) string {
	switch kind {
	case "slot", "shadow-root", "shadow-inner":
		return "shadow"
	default:
		return "light"
	}
}

func stringify(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	if v == nil {
		return ""
	}
	b, _ := json.Marshal(v)
	return string(b)
}

func stringifyOr(v any, def string) string {
	s := stringify(v)
	if s == "" {
		return def
	}
	return s
}

func intFromAny(v any) int {
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	case json.Number:
		i, _ := n.Int64()
		return int(i)
	case string:
		var i int
		fmt.Sscanf(n, "%d", &i)
		return i
	}
	return 0
}
