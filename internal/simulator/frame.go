package simulator

// 各场景的阶段基线耗时（ms）。layout/paint 在拖拽与滚动下更重，
// composite 在弹层动画下更重，便于演示“超预算出现在哪个阶段”。
var baseCost = map[string]map[string]float64{
	"drag":    {"input": 1.2, "script": 3.4, "style": 1.1, "layout": 5.6, "paint": 3.8, "composite": 2.2},
	"scroll":  {"input": 0.9, "script": 2.2, "style": 1.4, "layout": 4.8, "paint": 4.2, "composite": 2.6},
	"overlay": {"input": 0.6, "script": 2.8, "style": 1.8, "layout": 3.2, "paint": 3.0, "composite": 6.4},
}

// 周期性注入的超预算尖峰：每 5 帧让关键阶段翻倍，制造明确的超预算场景。
func spike(scenario string, seq int) (string, float64) {
	if seq%5 != 0 {
		return "", 0
	}
	switch scenario {
	case "drag":
		return "layout", 7.5
	case "scroll":
		return "paint", 6.5
	default:
		return "composite", 8.0
	}
}

// 缺失阶段：每 7 帧有一个阶段没有采到样本（cost 置 nil），
// 用于验证前端不会把缺失样本按 0ms 统计。
func missingAt(seq int) int {
	if seq%7 != 0 {
		return -1
	}
	return (seq / 7) % len(phaseNames)
}

func ptr(v float64) *float64 { return &v }

func buildFrame(seq int, at int64, scenario string) Frame {
	bases := baseCost[scenario]
	spikePhase, spikeCost := spike(scenario, seq)
	missing := missingAt(seq)
	phases := make([]Phase, 0, len(phaseNames))
	for index, name := range phaseNames {
		if index == missing {
			phases = append(phases, Phase{Name: name, Cost: nil})
			continue
		}
		cost := bases[name]
		if name == spikePhase {
			cost += spikeCost
		}
		// 微小确定性抖动，保证相邻帧耗时不同但测试可复现。
		cost += float64((seq*3+index*7)%5) * 0.1
		phases = append(phases, Phase{Name: name, Cost: ptr(cost)})
	}
	return Frame{
		Seq:      seq,
		At:       at,
		Scenario: scenario,
		BudgetMs: frameBudgetMs,
		Phases:   phases,
	}
}

func Scenarios() []string {
	out := make([]string, len(scenarios))
	copy(out, scenarios)
	return out
}

func PhaseNames() []string {
	out := make([]string, len(phaseNames))
	copy(out, phaseNames)
	return out
}
