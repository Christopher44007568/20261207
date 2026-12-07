package layoutdiff

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

type vectorFile struct {
	Version int          `json:"version"`
	Cases   []vectorCase `json:"cases"`
}

type vectorCase struct {
	Name     string    `json:"name"`
	Meta     CauseMeta `json:"meta"`
	Policy   Policy    `json:"policy"`
	Before   Snapshot  `json:"before"`
	After    Snapshot  `json:"after"`
	Expected struct {
		Statuses        map[string]string `json:"statuses"`
		ConflictCodes   map[string]string `json:"conflictCodes"`
		Summary         Summary           `json:"summary"`
		Verdict         string            `json:"verdict"`
		AssetVersionsOK bool              `json:"assetVersionsOK"`
	} `json:"expected"`
}

func loadVectors(t *testing.T) []vectorCase {
	t.Helper()
	path := filepath.Join("..", "..", "testdata", "diff-cases.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("读取共享向量失败: %v", err)
	}
	var vf vectorFile
	if err := json.Unmarshal(raw, &vf); err != nil {
		t.Fatalf("解析共享向量失败: %v", err)
	}
	if len(vf.Cases) == 0 {
		t.Fatal("共享向量为空")
	}
	return vf.Cases
}

func TestCompareVectors(t *testing.T) {
	for _, c := range loadVectors(t) {
		t.Run(c.Name, func(t *testing.T) {
			meta := c.Meta
			var cause *CauseMeta
			if meta.CauseCode != "" {
				cause = &meta
			}
			got := Compare("vector-run", &c.Before, &c.After, c.Policy, cause)

			if got.Verdict != c.Expected.Verdict {
				t.Errorf("verdict = %q, want %q (warnings=%v)", got.Verdict, c.Expected.Verdict, got.Warnings)
			}
			if got.AssetVersionsOK != c.Expected.AssetVersionsOK {
				t.Errorf("assetVersionsOK = %v, want %v (warnings=%v)", got.AssetVersionsOK, c.Expected.AssetVersionsOK, got.Warnings)
			}
			gs := got.Summary
			es := c.Expected.Summary
			if gs != es {
				t.Errorf("summary = %+v, want %+v", gs, es)
			}
			byID := map[string]Finding{}
			for _, f := range got.Findings {
				byID[f.ElementID] = f
			}
			for id, wantStatus := range c.Expected.Statuses {
				f, ok := byID[id]
				if !ok {
					t.Errorf("缺少元素结论 %s", id)
					continue
				}
				if f.Status != wantStatus {
					t.Errorf("元素 %s status = %q, want %q (dx=%.2f dy=%.2f dist=%.2f)", id, f.Status, wantStatus, f.DX, f.DY, f.Distance)
				}
			}
			for id, wantCode := range c.Expected.ConflictCodes {
				f, ok := byID[id]
				if !ok {
					t.Errorf("缺少元素结论 %s", id)
					continue
				}
				if f.Conflict == nil {
					t.Errorf("元素 %s 缺少冲突归因，期望 %s", id, wantCode)
					continue
				}
				if f.Conflict.Code != wantCode {
					t.Errorf("元素 %s conflict.code = %q, want %q", id, f.Conflict.Code, wantCode)
				}
				if f.Conflict.Source == "" && wantCode != "HIDDEN_EXCLUDED" {
					t.Errorf("元素 %s 冲突缺少具体来源 source", id)
				}
			}
		})
	}
}

func TestHiddenElementNeverBlocks(t *testing.T) {
	before := &Snapshot{Elements: []ElementSnapshot{
		{ID: "real", Rect: Rect{X: 0, Y: 0, Width: 10, Height: 10}, Rendered: true},
		{ID: "gone", Rect: Rect{X: 0, Y: 100, Width: 10, Height: 10}, Rendered: true},
	}}
	after := &Snapshot{Elements: []ElementSnapshot{
		{ID: "real", Rect: Rect{X: 0, Y: 0, Width: 10, Height: 10}, Rendered: true},
		{ID: "gone", Rect: Rect{}, Rendered: false, Hidden: true, HiddenReason: "display-none"},
	}}
	res := Compare("r", before, after, Policy{ThresholdPx: 2}, nil)
	if res.Verdict != VerdictPass {
		t.Fatalf("隐藏元素不应导致失败，verdict=%s findings=%+v", res.Verdict, res.Findings)
	}
	if res.Summary.Hidden != 1 || res.Summary.Moved != 0 {
		t.Fatalf("计数错误: %+v", res.Summary)
	}
}

func TestAcceptanceRerunStable(t *testing.T) {
	// 同一现场两次采集得到完全相同的位移；标记 12px 可接受后两次都应通过。
	mk := func() (*Snapshot, *Snapshot) {
		b := &Snapshot{Elements: []ElementSnapshot{{ID: "el", Rect: Rect{X: 1, Y: 2, Width: 40, Height: 20}, Rendered: true}}}
		a := &Snapshot{Elements: []ElementSnapshot{{ID: "el", Rect: Rect{X: 1, Y: 14, Width: 40, Height: 20}, Rendered: true}}}
		return b, a
	}
	policy := Policy{ThresholdPx: 2, Acceptances: []Acceptance{{ElementID: "el", TolerancePx: 12, Axis: "both"}}}
	for attempt := 0; attempt < 2; attempt++ {
		b, a := mk()
		res := Compare("r", b, a, policy, nil)
		if res.Verdict != VerdictPass || res.Findings[0].Status != StatusAccepted {
			t.Fatalf("第 %d 次重跑应稳定判定 accepted/pass: %+v", attempt+1, res.Findings[0])
		}
	}
}

func TestNormalizeAxis(t *testing.T) {
	cases := map[string]string{"": "both", "X": "x", "y": "y", "diagonal": "both"}
	for in, want := range cases {
		if got := NormalizeAxis(in); got != want {
			t.Errorf("NormalizeAxis(%q)=%q want %q", in, got, want)
		}
	}
}
