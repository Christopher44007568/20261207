// Package layoutdiff 实现布局稳定性回归的纯判定逻辑：
// 区分真实位移（moved）、隐藏元素（hidden）、阈值内（within-threshold）、
// 用户标记的可接受位移（accepted）以及新增/移除元素。
//
// 该包不依赖 DOM 或网络，输入为浏览器探针采集的快照，
// 与 src/layout-diff.js 共用 testdata/diff-cases.json 判定向量。
package layoutdiff

import (
	"math"
	"sort"
	"strings"
)

const epsilon = 1e-3

// 元素状态常量，与前端 layout-diff.js 保持一致。
const (
	StatusStable          = "stable"
	StatusWithinThreshold = "within-threshold"
	StatusAccepted        = "accepted"
	StatusMoved           = "moved"
	StatusHidden          = "hidden"
	StatusAdded           = "added"
	StatusRemoved         = "removed"
)

// Verdict 取值。
const (
	VerdictPass          = "pass"
	VerdictFail          = "fail"
	VerdictAssetConflict = "asset-conflict"
)

// Rect 是元素相对快照坐标系的矩形盒（像素）。
type Rect struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

// AssetVersion 描述一个被锁定的字体/素材版本。
type AssetVersion struct {
	Kind    string `json:"kind"`
	Name    string `json:"name"`
	Version string `json:"version"`
	Path    string `json:"path"`
	SHA256  string `json:"sha256,omitempty"`
}

// ElementSnapshot 是单个被追踪元素在某一阶段的位置与可见性记录。
type ElementSnapshot struct {
	ID           string `json:"id"`
	Label        string `json:"label,omitempty"`
	Tag          string `json:"tag,omitempty"`
	Rect         Rect   `json:"rect"`
	Rendered     bool   `json:"rendered"`
	Hidden       bool   `json:"hidden,omitempty"`
	HiddenReason string `json:"hiddenReason,omitempty"`
	FontFamily   string `json:"fontFamily,omitempty"`
}

// Snapshot 是一个场景在 before/after 阶段的完整快照。
type Snapshot struct {
	ScenarioID    string                  `json:"scenarioId"`
	Phase         string                  `json:"phase,omitempty"`
	CapturedAt    string                  `json:"capturedAt,omitempty"`
	AssetManifest map[string]AssetVersion `json:"assetManifest,omitempty"`
	Elements      []ElementSnapshot       `json:"elements"`
}

// Acceptance 是用户对某个元素标出的可接受位移规则。
type Acceptance struct {
	ElementID   string  `json:"elementId"`
	TolerancePx float64 `json:"tolerancePx"`
	Axis        string  `json:"axis,omitempty"` // both | x | y，默认 both
	Reason      string  `json:"reason,omitempty"`
}

// Policy 是本次比较使用的阈值与人工标记。
type Policy struct {
	ThresholdPx float64      `json:"thresholdPx"`
	Acceptances []Acceptance `json:"acceptances"`
}

// CauseMeta 描述场景变更的具体冲突来源。
type CauseMeta struct {
	ScenarioID string `json:"scenarioId"`
	CauseCode  string `json:"causeCode"`
	Source     string `json:"source"`
	TriggerID  string `json:"triggerId,omitempty"`
	Message    string `json:"message,omitempty"`
}

// Conflict 把异常元素定位到具体冲突（变更来源/触发元素）。
type Conflict struct {
	Code       string   `json:"code"`
	Message    string   `json:"message"`
	Source     string   `json:"source,omitempty"`
	TriggerID  string   `json:"triggerId,omitempty"`
	RelatedIDs []string `json:"relatedIds,omitempty"`
}

// Finding 是单个元素的比较结论。
type Finding struct {
	ElementID    string    `json:"elementId"`
	Label        string    `json:"label,omitempty"`
	Status       string    `json:"status"`
	DX           float64   `json:"dx"`
	DY           float64   `json:"dy"`
	Distance     float64   `json:"distance"`
	Metric       float64   `json:"metric"`
	ThresholdPx  float64   `json:"thresholdPx"`
	TolerancePx  float64   `json:"tolerancePx,omitempty"`
	Axis         string    `json:"axis,omitempty"`
	Before       *Rect     `json:"before,omitempty"`
	After        *Rect     `json:"after,omitempty"`
	HiddenReason string    `json:"hiddenReason,omitempty"`
	Conflict     *Conflict `json:"conflict,omitempty"`
}

// Summary 是各状态计数。
type Summary struct {
	Total           int `json:"total"`
	Stable          int `json:"stable"`
	WithinThreshold int `json:"withinThreshold"`
	Accepted        int `json:"accepted"`
	Moved           int `json:"moved"`
	Hidden          int `json:"hidden"`
	Added           int `json:"added"`
	Removed         int `json:"removed"`
}

// Result 是一个场景的完整比较结果。
type Result struct {
	RunID           string    `json:"runId,omitempty"`
	ScenarioID      string    `json:"scenarioId"`
	Verdict         string    `json:"verdict"`
	Summary         Summary   `json:"summary"`
	Findings        []Finding `json:"findings"`
	AssetVersionsOK bool      `json:"assetVersionsOK"`
	Warnings        []string  `json:"warnings,omitempty"`
}

func round2(v float64) float64 { return math.Round(v*100) / 100 }

func acceptanceFor(p Policy, id string) *Acceptance {
	for i := range p.Acceptances {
		if p.Acceptances[i].ElementID == id {
			a := p.Acceptances[i]
			if a.Axis == "" {
				a.Axis = "both"
			}
			return &a
		}
	}
	return nil
}

// metricFor 按接受规则的轴向返回位移度量。
func metricFor(dx, dy float64, axis string) float64 {
	switch axis {
	case "x":
		return math.Abs(dx)
	case "y":
		return math.Abs(dy)
	default:
		return math.Hypot(dx, dy)
	}
}

// AssetVersionsMatch 校验前后快照使用同一字体/素材版本。
func AssetVersionsMatch(before, after *Snapshot) (bool, []string) {
	warnings := []string{}
	keys := map[string]bool{}
	for k := range before.AssetManifest {
		keys[k] = true
	}
	for k := range after.AssetManifest {
		keys[k] = true
	}
	for k := range keys {
		b, bok := before.AssetManifest[k]
		a, aok := after.AssetManifest[k]
		if bok && aok && (b.Version != a.Version || b.SHA256 != a.SHA256 || b.Path != a.Path) {
			warnings = append(warnings, "asset-version-mismatch:"+k)
		} else if bok != aok {
			warnings = append(warnings, "asset-manifest-missing:"+k)
		}
	}
	sort.Strings(warnings)
	return len(warnings) == 0, warnings
}

func conflictFor(meta *CauseMeta, elementID, status string) *Conflict {
	if meta == nil || meta.CauseCode == "" {
		return nil
	}
	c := &Conflict{
		Code:      meta.CauseCode,
		Message:   meta.Message,
		Source:    meta.Source,
		TriggerID: meta.TriggerID,
	}
	if c.Message == "" {
		c.Message = "元素位移可归因于场景变更：" + meta.CauseCode
	}
	related := []string{}
	if meta.TriggerID != "" && meta.TriggerID != elementID {
		related = append(related, meta.TriggerID)
	}
	if len(related) > 0 {
		c.RelatedIDs = related
	}
	if status == StatusHidden {
		c.Code = "HIDDEN_EXCLUDED"
		c.Message = "元素在某一阶段不参与布局，其变化不计入回归结果"
	}
	return c
}

// Compare 比较同一场景的前后快照，返回分类结论。
func Compare(runID string, before, after *Snapshot, policy Policy, meta *CauseMeta) *Result {
	res := &Result{RunID: runID, ScenarioID: before.ScenarioID, Findings: []Finding{}, AssetVersionsOK: true}
	if after != nil && after.ScenarioID != "" {
		res.ScenarioID = after.ScenarioID
	}
	if policy.ThresholdPx < 0 {
		policy.ThresholdPx = 0
	}

	assetOK, warnings := AssetVersionsMatch(before, after)
	res.AssetVersionsOK = assetOK
	res.Warnings = warnings

	beforeMap := map[string]ElementSnapshot{}
	afterMap := map[string]ElementSnapshot{}
	order := []string{}
	seen := map[string]bool{}
	for _, el := range before.Elements {
		beforeMap[el.ID] = el
		if !seen[el.ID] {
			seen[el.ID] = true
			order = append(order, el.ID)
		}
	}
	for _, el := range after.Elements {
		afterMap[el.ID] = el
		if !seen[el.ID] {
			seen[el.ID] = true
			order = append(order, el.ID)
		}
	}

	for _, id := range order {
		b, inBefore := beforeMap[id]
		a, inAfter := afterMap[id]
		f := Finding{ElementID: id, ThresholdPx: policy.ThresholdPx}
		if inBefore {
			bl := b.Label
			f.Label = bl
			br := b.Rect
			f.Before = &br
		}
		if inAfter {
			if f.Label == "" {
				f.Label = a.Label
			}
			ar := a.Rect
			f.After = &ar
		}

		switch {
		case inBefore && inAfter:
			f.DX = round2(a.Rect.X - b.Rect.X)
			f.DY = round2(a.Rect.Y - b.Rect.Y)
			f.Distance = round2(math.Hypot(a.Rect.X-b.Rect.X, a.Rect.Y-b.Rect.Y))
			if !b.Rendered || !a.Rendered {
				f.Status = StatusHidden
				if !a.Rendered {
					f.HiddenReason = a.HiddenReason
				} else {
					f.HiddenReason = b.HiddenReason
				}
				f.Conflict = conflictFor(meta, id, StatusHidden)
			} else {
				rawDist := math.Hypot(a.Rect.X-b.Rect.X, a.Rect.Y-b.Rect.Y)
				acc := acceptanceFor(policy, id)
				if rawDist <= epsilon {
					f.Status = StatusStable
					f.Metric = f.Distance
				} else if acc != nil {
					axis := acc.Axis
					metric := metricFor(a.Rect.X-b.Rect.X, a.Rect.Y-b.Rect.Y, axis)
					f.Metric = round2(metric)
					f.TolerancePx = acc.TolerancePx
					f.Axis = axis
					if metric <= acc.TolerancePx+epsilon {
						f.Status = StatusAccepted
					} else if rawDist <= policy.ThresholdPx {
						f.Status = StatusWithinThreshold
						f.Metric = f.Distance
					} else {
						f.Status = StatusMoved
						f.Metric = f.Distance
						f.Conflict = conflictFor(meta, id, StatusMoved)
					}
				} else if rawDist <= policy.ThresholdPx+epsilon {
					f.Status = StatusWithinThreshold
					f.Metric = f.Distance
				} else {
					f.Status = StatusMoved
					f.Metric = f.Distance
					f.Conflict = conflictFor(meta, id, StatusMoved)
				}
			}
		case inAfter && !inBefore:
			ar := a.Rect
			f.After = &ar
			if a.Rendered {
				f.Status = StatusAdded
				f.Conflict = conflictFor(meta, id, StatusAdded)
			} else {
				f.Status = StatusHidden
				f.HiddenReason = a.HiddenReason
				f.Conflict = conflictFor(meta, id, StatusHidden)
			}
		case inBefore && !inAfter:
			br := b.Rect
			f.Before = &br
			if b.Rendered {
				f.Status = StatusRemoved
				f.Conflict = conflictFor(meta, id, StatusRemoved)
			} else {
				f.Status = StatusHidden
				f.HiddenReason = b.HiddenReason
				f.Conflict = conflictFor(meta, id, StatusHidden)
			}
		}
		res.Findings = append(res.Findings, f)
	}

	res.Summary = summarize(res.Findings)
	switch {
	case !assetOK:
		res.Verdict = VerdictAssetConflict
	case res.Summary.Moved > 0 || res.Summary.Removed > 0:
		res.Verdict = VerdictFail
	default:
		res.Verdict = VerdictPass
	}
	return res
}

func summarize(findings []Finding) Summary {
	s := Summary{Total: len(findings)}
	for _, f := range findings {
		switch f.Status {
		case StatusStable:
			s.Stable++
		case StatusWithinThreshold:
			s.WithinThreshold++
		case StatusAccepted:
			s.Accepted++
		case StatusMoved:
			s.Moved++
		case StatusHidden:
			s.Hidden++
		case StatusAdded:
			s.Added++
		case StatusRemoved:
			s.Removed++
		}
	}
	return s
}

// BlockingCount 返回影响通过判定的元素数（真实位移 + 移除）。
func BlockingCount(s Summary) int { return s.Moved + s.Removed }

// NormalizeAxis 归一化接受规则轴向，供 API 层复用。
func NormalizeAxis(axis string) string {
	axis = strings.TrimSpace(strings.ToLower(axis))
	if axis == "x" || axis == "y" {
		return axis
	}
	return "both"
}
