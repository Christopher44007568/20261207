package main

import (
	"strings"
	"sync"
	"time"
)

// 场景：本地联调时可切换的预置状态。
var (
	scenarioMu   sync.RWMutex
	scenarioName = "default"
)

// CurrentScenario 返回当前场景名。
func CurrentScenario() string {
	scenarioMu.RLock()
	defer scenarioMu.RUnlock()
	return scenarioName
}

// SwitchScenario 切换场景并重置存储为对应预置数据。
func SwitchScenario(name string) bool {
	scenarioMu.Lock()
	defer scenarioMu.Unlock()
	switch name {
	case "default", "conflict", "split-merge", "delete-restore":
		scenarioName = name
	default:
		return false
	}
	store.reset(name)
	return true
}

func (s *Store) reset(scenario string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.scenario = scenario
	s.versions = nil
	s.annotations = map[string]*Annotation{}
	s.opLog = nil
	s.nextAnnoID = 0
	base := DocVersion{
		ID: 1,
		Paragraphs: []string{
			"选区范围批注工具支持跨段落创建高亮。用户可以从第一段中间拖选到第二段末尾，系统会保存起止锚点与上下文。",
			"当文本被修改后，批注范围会依据锚点重新映射；若选区被拆分或合并，批注进入待确认队列，由用户决定保留或放弃。",
			"删除选区内容不会删除批注本身，批注会被标记失效原因；恢复旧版本时，批注范围将重新映射到该版本。",
		},
		CreatedAt: time.Now(),
		Source:    "seed(" + scenario + ")",
	}
	s.versions = append(s.versions, base)

	seed := func(a Anchor, comment, text string, fragments []string) {
		s.nextAnnoID++
		anno := &Annotation{
			ID: "anno-" + itoa(s.nextAnnoID), Comment: comment, Anchor: a,
			Text: text, Fragments: fragments, Status: StatusActive,
			VersionID: 1, CreatedAt: time.Now(), CreatedBy: "seed",
		}
		if r, ok := rangeFromAnchor(base.Paragraphs, a); ok {
			anno.Ranges = []TextRange{r}
		}
		anno.History = append(anno.History, HistoryEntry{At: time.Now(), VersionID: 1, Action: "create", Detail: "场景预置"})
		s.annotations[anno.ID] = anno
	}

	switch scenario {
	case "split-merge":
		// 预置一条跨段落批注，便于演示编辑后拆分/合并进入待确认。
		seed(Anchor{
			StartPara: 0, StartOffset: 18, EndPara: 1, EndOffset: 21,
			StartPrefix: "建高亮。", StartQuote: "用户可以",
			EndQuote: "重新映射", EndSuffix: "；若选区",
		}, "跨段落重点", selectedText(base.Paragraphs, 0, 18, 1, 21),
			fragmentsOf(base.Paragraphs, 0, 18, 1, 21))
	case "delete-restore":
		seed(Anchor{
			StartPara: 2, StartOffset: 0, EndPara: 2, EndOffset: 14,
			StartPrefix: "", StartQuote: "删除选区",
			EndQuote: "批注本身", EndSuffix: "，批注会",
		}, "待删除演示", selectedText(base.Paragraphs, 2, 0, 2, 14),
			fragmentsOf(base.Paragraphs, 2, 0, 2, 14))
	}
	s.logOp("system", "switch_scenario", 1, "", "", true, "", "scenario="+scenario)
}

// selectedText 取跨段落选区的完整文本（以 \n 连接）。
func selectedText(paras []string, sp, so, ep, eo int) string {
	return strings.Join(fragmentsOf(paras, sp, so, ep, eo), "\n")
}

// fragmentsOf 按段落切分选区文本。
func fragmentsOf(paras []string, sp, so, ep, eo int) []string {
	var out []string
	for i := sp; i <= ep && i < len(paras); i++ {
		r := []rune(paras[i])
		lo, hi := 0, len(r)
		if i == sp {
			lo = so
		}
		if i == ep {
			hi = eo
		}
		if lo > hi {
			lo = hi
		}
		out = append(out, string(r[lo:hi]))
	}
	return out
}
