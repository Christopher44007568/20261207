// Package mockapi serves the fixed sample payloads used by the local
// orientation (portrait/landscape) test loop. Every response is deterministic
// so the same version always produces the same result.
package mockapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
)

// Step is one item of the exhibit-control step list.
type Step struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Requires   string `json:"requires"`
	ActionHint string `json:"actionHint"`
}

// Payload is the fixed sample returned for one (channel, phase) pair.
type Payload struct {
	Version      string            `json:"version"`
	Channel      string            `json:"channel"`
	Phase        string            `json:"phase"`
	DataSource   string            `json:"dataSource"`
	Schema       int               `json:"schema"`
	LayoutHints  map[string]string `json:"layoutHints"`
	Steps        []Step            `json:"steps"`
	RotationLock string            `json:"rotationLock"`
	ReleaseNotes string            `json:"releaseNotes"`
}

// NewVersionEvent is pushed by the background-version endpoint.
type NewVersionEvent struct {
	Type    string `json:"type"`
	Version string `json:"version"`
	Channel string `json:"channel"`
	Phase   string `json:"phase"`
	Source  string `json:"source"`
	Message string `json:"message"`
}

var steps = []Step{
	{ID: "S1", Name: "设备自检", Requires: "portrait", ActionHint: "核对设备编号与传感器状态"},
	{ID: "S2", Name: "内容核对", Requires: "landscape", ActionHint: "在横屏预览中逐屏核对素材"},
	{ID: "S3", Name: "互动联调", Requires: "any", ActionHint: "触发互动并观察反馈"},
	{ID: "S4", Name: "结果确认", Requires: "portrait", ActionHint: "填写说明并提交确认结果"},
}

// samples is the fixed, version-differentiated data set.
var samples = map[string]map[string]Payload{
	"stable": {
		"portrait": Payload{
			Version: "1.4.0", Channel: "stable", Phase: "portrait",
			DataSource: "fixture://stable/portrait/v1.4.0", Schema: 1,
			LayoutHints: map[string]string{
				"preview": "top", "steps": "middle", "controls": "bottom",
				"columns": "1", "noteWidth": "single-column",
			},
			Steps:        steps,
			RotationLock: "unlocked",
			ReleaseNotes: "稳定版竖屏样例：单列操作区",
		},
		"landscape": Payload{
			Version: "1.4.0", Channel: "stable", Phase: "landscape",
			DataSource: "fixture://stable/landscape/v1.4.0", Schema: 1,
			LayoutHints: map[string]string{
				"preview": "left", "steps": "center", "controls": "right",
				"columns": "3", "noteWidth": "side-panel",
			},
			Steps:        steps,
			RotationLock: "unlocked",
			ReleaseNotes: "稳定版横屏样例：预览/步骤/操作三栏",
		},
	},
	"beta": {
		"portrait": Payload{
			Version: "2.0.0", Channel: "beta", Phase: "portrait",
			DataSource: "fixture://beta/portrait/v2.0.0", Schema: 2,
			LayoutHints: map[string]string{
				"preview": "top", "steps": "collapsible", "controls": "bottom",
				"columns": "1", "noteWidth": "single-column", "gestureNav": "on",
			},
			Steps:        steps,
			RotationLock: "unlocked",
			ReleaseNotes: "测试版竖屏样例：步骤区可折叠，支持手势切换",
		},
		"landscape": Payload{
			Version: "2.0.0", Channel: "beta", Phase: "landscape",
			DataSource: "fixture://beta/landscape/v2.0.0", Schema: 2,
			LayoutHints: map[string]string{
				"preview": "left", "steps": "center-rail", "controls": "right",
				"columns": "3", "noteWidth": "docked", "gestureNav": "on",
			},
			Steps:        steps,
			RotationLock: "unlocked",
			ReleaseNotes: "测试版横屏样例：步骤轨道化，说明区停靠",
		},
	},
}

func normalizePhase(phase string) (string, error) {
	switch strings.ToLower(phase) {
	case "", "portrait":
		return "portrait", nil
	case "landscape":
		return "landscape", nil
	default:
		return "", fmt.Errorf("unknown phase %q", phase)
	}
}

// Sample returns the fixed payload for a channel and phase.
func Sample(channel, phase string) (Payload, error) {
	channel = strings.ToLower(channel)
	if channel == "" {
		channel = "stable"
	}
	phases, ok := samples[channel]
	if !ok {
		return Payload{}, fmt.Errorf("unknown channel %q", channel)
	}
	phase, err := normalizePhase(phase)
	if err != nil {
		return Payload{}, err
	}
	return phases[phase], nil
}

// VersionFor reports the version bound to a channel.
func VersionFor(channel string) (string, error) {
	p, err := Sample(channel, "portrait")
	if err != nil {
		return "", err
	}
	return p.Version, nil
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// Handler returns the mock API router.
func Handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/sample", func(w http.ResponseWriter, r *http.Request) {
		channel := r.URL.Query().Get("channel")
		phase := r.URL.Query().Get("phase")
		p, err := Sample(channel, phase)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": err.Error(), "atStep": "request-validation",
			})
			return
		}
		w.Header().Set("X-Data-Source", p.DataSource)
		w.Header().Set("X-Version", p.Version)
		writeJSON(w, http.StatusOK, p)
	})

	mux.HandleFunc("POST /api/version-event", func(w http.ResponseWriter, r *http.Request) {
		channel := r.URL.Query().Get("channel")
		phase, err := normalizePhase(r.URL.Query().Get("phase"))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": err.Error(), "atStep": "request-validation",
			})
			return
		}
		p, err := Sample(channel, phase)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": err.Error(), "atStep": "request-validation",
			})
			return
		}
		evt := NewVersionEvent{
			Type:    "new-version",
			Version: p.Version,
			Channel: p.Channel,
			Phase:   phase,
			Source:  "fixture://background-push/" + p.Channel + "/" + phase,
			Message: "后台推送新版本：" + p.Version,
		}
		w.Header().Set("X-Data-Source", evt.Source)
		writeJSON(w, http.StatusOK, evt)
	})

	return mux
}
