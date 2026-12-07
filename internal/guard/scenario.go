package guard

import (
	"fmt"
	"sort"
	"sync"
)

// ScriptRecord is one record the Go test endpoint returns in call order for
// a scenario. Order is the 1-based position inside the scenario script.
type ScriptRecord struct {
	Order   int            `json:"order"`
	Action  string         `json:"action"`
	Title   string         `json:"title"`
	Payload map[string]any `json:"payload,omitempty"`
}

// Scenario is a switchable, ordered record script for the test endpoint.
type Scenario struct {
	Name        string         `json:"name"`
	Title       string         `json:"title"`
	Description string         `json:"description"`
	Strict      bool           `json:"strict"`
	Records     []ScriptRecord `json:"records"`
}

// ScenarioRegistry holds the built-in scenarios.
type ScenarioRegistry struct {
	scenarios map[string]*Scenario
	order     []string
}

// NewScenarioRegistry builds the six guard scenarios.
func NewScenarioRegistry() *ScenarioRegistry {
	registry := &ScenarioRegistry{scenarios: map[string]*Scenario{}}
	registry.register(buildNormalScenario())
	registry.register(buildSettleScenario())
	registry.register(buildOverBudgetScenario())
	registry.register(buildExitStrictScenario())
	registry.register(buildLateResultScenario())
	registry.register(buildCancelResumeScenario())
	return registry
}

func (r *ScenarioRegistry) register(scenario *Scenario) {
	r.scenarios[scenario.Name] = scenario
	r.order = append(r.order, scenario.Name)
}

// Get returns a scenario by name.
func (r *ScenarioRegistry) Get(name string) (*Scenario, bool) {
	scenario, ok := r.scenarios[name]
	return scenario, ok
}

// List returns scenarios in registration order.
func (r *ScenarioRegistry) List() []*Scenario {
	out := make([]*Scenario, 0, len(r.order))
	for _, name := range r.order {
		out = append(out, r.scenarios[name])
	}
	return out
}

// Names returns scenario names sorted for stable output.
func (r *ScenarioRegistry) Names() []string {
	names := make([]string, 0, len(r.order))
	names = append(names, r.order...)
	sort.Strings(names)
	return names
}

// ScriptPlayer serves a scenario's records one at a time in call order with a
// cursor. Switching scenario resets the cursor to the first record.
type ScriptPlayer struct {
	mu       sync.Mutex
	registry *ScenarioRegistry
	current  string
	cursor   int
}

// NewScriptPlayer starts on the normal scenario at cursor zero.
func NewScriptPlayer(registry *ScenarioRegistry) *ScriptPlayer {
	return &ScriptPlayer{registry: registry, current: ScenarioNormal}
}

// Switch changes the active scenario and rewinds its cursor.
func (p *ScriptPlayer) Switch(name string) (*Scenario, error) {
	scenario, ok := p.registry.Get(name)
	if !ok {
		return nil, fmt.Errorf("unknown scenario %q", name)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.current = name
	p.cursor = 0
	return scenario, nil
}

// Current returns the active scenario.
func (p *ScriptPlayer) Current() *Scenario {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.registry.scenarios[p.current]
}

// CurrentName returns the active scenario name.
func (p *ScriptPlayer) CurrentName() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.current
}

// Cursor returns the number of records already served.
func (p *ScriptPlayer) Cursor() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.cursor
}

// Next returns the next script record in call order. When the script is
// exhausted it returns ok=false and the cursor stays at the end.
func (p *ScriptPlayer) Next() (ScriptRecord, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	scenario := p.registry.scenarios[p.current]
	if p.cursor >= len(scenario.Records) {
		return ScriptRecord{}, false
	}
	record := scenario.Records[p.cursor]
	p.cursor++
	return record, true
}

// Reset rewinds the cursor of the current scenario.
func (p *ScriptPlayer) Reset() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.cursor = 0
}

func script(order int, action, title string, payload map[string]any) ScriptRecord {
	if payload == nil {
		payload = map[string]any{}
	}
	return ScriptRecord{Order: order, Action: action, Title: title, Payload: payload}
}

func buildNormalScenario() *Scenario {
	return &Scenario{
		Name: ScenarioNormal, Title: "常规滚动（预算内）", Strict: false,
		Description: "健康的虚拟滚动：渲染次数、可见节点与输入延迟都在默认预算内，保持完整交互。",
		Records: []ScriptRecord{
			script(1, "scenario.start", "切换到常规场景", map[string]any{"scenario": ScenarioNormal, "strict": false}),
			script(2, "scroll.begin", "开始一次滚动", map[string]any{"scrollId": "script-normal-1", "version": 1, "anchor": map[string]any{"firstVisibleIndex": 0, "scrollTop": 0, "rowHeight": 34}}),
			script(3, "scroll.sample", "帧采样", map[string]any{"renderCalls": 18, "visibleNodes": 18, "inputLatencyMs": 6}),
			script(4, "scroll.sample", "帧采样", map[string]any{"renderCalls": 36, "visibleNodes": 20, "inputLatencyMs": 8}),
			script(5, "scroll.settled", "一次滚动只结算最终指标", map[string]any{"scrollId": "script-normal-1", "renderCalls": 36, "visibleNodes": 20, "inputLatencyMs": 8, "samples": 2, "degraded": false}),
			script(6, "guard.keep-full", "预算内保持完整绘制", map[string]any{"mode": ModeFull, "disabledDraws": []string{}}),
		},
	}
}

func buildSettleScenario() *Scenario {
	return &Scenario{
		Name: ScenarioScrollSettle, Title: "单滚动单次结算", Strict: false,
		Description: "同一次滚动产生多个中间样本，但只在滚动结束时结算一条最终指标，旧样本不产生结算。",
		Records: []ScriptRecord{
			script(1, "scenario.start", "切换到单次结算场景", map[string]any{"scenario": ScenarioScrollSettle}),
			script(2, "scroll.begin", "开始滚动手势", map[string]any{"scrollId": "script-settle-1", "version": 1}),
			script(3, "scroll.sample", "中间样本 1（不结算）", map[string]any{"renderCalls": 12, "visibleNodes": 16, "inputLatencyMs": 5}),
			script(4, "scroll.sample", "中间样本 2（不结算）", map[string]any{"renderCalls": 25, "visibleNodes": 19, "inputLatencyMs": 7}),
			script(5, "scroll.sample", "中间样本 3（不结算）", map[string]any{"renderCalls": 41, "visibleNodes": 21, "inputLatencyMs": 9}),
			script(6, "scroll.settled", "仅结算最终指标一条", map[string]any{"scrollId": "script-settle-1", "renderCalls": 41, "visibleNodes": 21, "inputLatencyMs": 9, "intermediateSamples": 3, "settlements": 1}),
			script(7, "scroll.settle-ignored", "重复结算被幂等忽略", map[string]any{"scrollId": "script-settle-1", "alreadySettled": true}),
		},
	}
}

func buildOverBudgetScenario() *Scenario {
	return &Scenario{
		Name: ScenarioOverBudget, Title: "严格模式超预算降级", Strict: true,
		Description: "严格模式下滚动指标超过预算：只关闭非关键绘制，数据集 10000 行与当前选择原样保留。",
		Records: []ScriptRecord{
			script(1, "strict.enabled", "用户开启严格模式", map[string]any{"strict": true, "budget": map[string]any{"maxRenderCalls": 60, "maxVisibleNodes": 32, "maxInputLatencyMs": 16}}),
			script(2, "scroll.begin", "开始滚动", map[string]any{"scrollId": "script-over-1", "version": 1, "anchor": map[string]any{"firstVisibleIndex": 120, "scrollTop": 4080, "rowHeight": 34}, "keyboard": map[string]any{"focusedRow": 123}}),
			script(3, "scroll.sample", "超预算帧：渲染爆炸/节点过多/延迟升高", map[string]any{"renderCalls": 260, "visibleNodes": 120, "inputLatencyMs": 48}),
			script(4, "scroll.settled", "结算最终超预算指标", map[string]any{"scrollId": "script-over-1", "renderCalls": 260, "visibleNodes": 120, "inputLatencyMs": 48}),
			script(5, "guard.degraded", "降级非关键绘制", map[string]any{
				"active": true, "mode": ModeDegraded,
				"breaches": []map[string]any{
					{"metric": "renderCalls", "value": 260, "limit": 60},
					{"metric": "visibleNodes", "value": 120, "limit": 32},
					{"metric": "inputLatencyMs", "value": 48, "limit": 16},
				},
				"disabledDraws": []string{"row-shadows", "rich-cells", "overscan-buffer", "row-stripes", "hover-effects", "decorative-gradient"},
			}),
			script(6, "table.data-intact", "数据与选择未删除", map[string]any{"dataRows": 10000, "dataRetained": true, "selection": []int{7, 42}, "selectionCount": 2}),
			script(7, "interaction.kept", "核心交互保留", map[string]any{"keptInteractions": []string{"virtual-scroll", "keyboard-navigation", "row-selection", "data-rendering", "anchor-restore"}}),
		},
	}
}

func buildExitStrictScenario() *Scenario {
	return &Scenario{
		Name: ScenarioExitStrict, Title: "退出严格并恢复位置", Strict: false,
		Description: "退出严格模式后恢复完整交互，按当前滚动锚点与键盘位置重新定位，并开启新版本重新测量。",
		Records: []ScriptRecord{
			script(1, "strict.exit", "用户退出严格模式", map[string]any{"strict": false}),
			script(2, "position.restore", "恢复滚动锚点与键盘位置", map[string]any{
				"anchor":    map[string]any{"firstVisibleIndex": 120, "scrollTop": 4080, "rowHeight": 34, "viewportHeight": 560},
				"keyboard":  map[string]any{"focusedRow": 123, "activeCell": "name"},
				"selection": []int{7, 42},
			}),
			script(3, "run.rerun", "退出后重新测量（新版本）", map[string]any{"version": 2, "runId": "run-2", "reason": "strict-exit-remeasure"}),
			script(4, "guard.full-restored", "完整交互与全部绘制恢复", map[string]any{"mode": ModeFull, "active": false, "enabledDraws": []string{"row-stripes", "row-shadows", "rich-cells", "hover-effects", "overscan-buffer", "decorative-gradient"}}),
			script(5, "scroll.remeasure", "新周期只结算新滚动", map[string]any{"version": 2, "note": "旧版本样本不再进入当前指标"}),
		},
	}
}

func buildLateResultScenario() *Scenario {
	return &Scenario{
		Name: ScenarioLateResult, Title: "迟到结果版本隔离", Strict: false,
		Description: "每次重跑都递增版本；携带旧版本的迟到结果进入隔离区，不覆盖当前运行结果。",
		Records: []ScriptRecord{
			script(1, "run.rerun", "第一次重跑", map[string]any{"version": 2, "runId": "run-2", "reason": "manual-rerun"}),
			script(2, "run.rerun", "再次重跑", map[string]any{"version": 3, "runId": "run-3", "reason": "manual-rerun"}),
			script(3, "result.late", "旧版本迟到结果到达", map[string]any{"resultVersion": 2, "currentVersion": 3, "reason": "version_mismatch", "isolated": true}),
			script(4, "late.quarantine", "结果被隔离", map[string]any{"lateCount": 1, "doesNotAffect": "current-run-3"}),
			script(5, "result.accepted", "当前版本结果正常接收", map[string]any{"version": 3, "accepted": true}),
		},
	}
}

func buildCancelResumeScenario() *Scenario {
	return &Scenario{
		Name: ScenarioCancelResume, Title: "取消后暂存可续作", Strict: false,
		Description: "取消性能流程任务后，已暂存记录全部带任务身份并保留；同一任务身份可从断点续作到完成。",
		Records: []ScriptRecord{
			script(1, "task.create", "创建性能流程任务", map[string]any{"taskId": "task-demo-0001", "kind": "measure", "total": 4, "status": "running"}),
			script(2, "task.stage", "暂存记录 1（带任务身份）", map[string]any{"taskId": "task-demo-0001", "seq": 1}),
			script(3, "task.stage", "暂存记录 2（带任务身份）", map[string]any{"taskId": "task-demo-0001", "seq": 2}),
			script(4, "task.cancel", "用户取消任务", map[string]any{"taskId": "task-demo-0001", "status": "canceled", "stagedCount": 2, "recordsCarryTaskIdentity": true}),
			script(5, "task.staged-retained", "暂存记录保留可查", map[string]any{"taskId": "task-demo-0001", "staged": 2}),
			script(6, "task.resume", "按同一任务身份续作", map[string]any{"taskId": "task-demo-0001", "status": "running", "cursor": 2}),
			script(7, "task.stage", "续作暂存记录 3、4", map[string]any{"taskId": "task-demo-0001", "seq": []int{3, 4}}),
			script(8, "task.complete", "任务完成，身份一致", map[string]any{"taskId": "task-demo-0001", "status": "completed", "stagedCount": 4, "sameTaskIdentity": true}),
		},
	}
}
