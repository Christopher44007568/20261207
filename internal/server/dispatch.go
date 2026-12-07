package server

import (
	"context"
	"sync"
	"time"

	"layoutregression/internal/layoutdiff"
	"layoutregression/internal/scenarios"
)

// DispatchItem 是一个场景的待比较快照与策略。
type DispatchItem struct {
	ScenarioID  string              `json:"scenarioId"`
	Policy      layoutdiff.Policy   `json:"policy"`
	Before      layoutdiff.Snapshot `json:"before"`
	After       layoutdiff.Snapshot `json:"after"`
	InjectError bool                `json:"injectError,omitempty"`
}

// DispatchRequest 是一次并发回归下发请求。
type DispatchRequest struct {
	RunID       string         `json:"runId"`
	InjectFault bool           `json:"injectFault,omitempty"`
	Items       []DispatchItem `json:"items"`
}

// ItemEvent 是“分别下发”的单场景结果事件（NDJSON 一行一个）。
type ItemEvent struct {
	Type         string             `json:"type"` // scenario-result | scenario-error
	Seq          int                `json:"seq"`
	RunID        string             `json:"runId"`
	ScenarioID   string             `json:"scenarioId"`
	DispatchedAt time.Time          `json:"dispatchedAt"`
	Result       *layoutdiff.Result `json:"result,omitempty"`
	Error        *APIError          `json:"error,omitempty"`
}

// APIError 是结构化错误载荷。
type APIError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *APIError) Error() string { return e.Code + ": " + e.Message }

// Comparator 抽象单场景比较，便于测试注入可控延迟与并发顺序。
type Comparator func(runID string, item DispatchItem, meta *scenarios.Scenario) *layoutdiff.Result

// Dispatcher 把多个场景的比较放到独立 goroutine 中并发执行，
// 结果通过事件通道按完成顺序分别下发。
type Dispatcher struct {
	Catalog   *CatalogHolder
	CompareFn Comparator
}

// NewDispatcher 创建默认分发器（使用 layoutdiff.Compare）。
func NewDispatcher(catalog *CatalogHolder) *Dispatcher {
	d := &Dispatcher{Catalog: catalog}
	d.CompareFn = func(runID string, item DispatchItem, meta *scenarios.Scenario) *layoutdiff.Result {
		var cause *layoutdiff.CauseMeta
		if meta != nil {
			cause = &layoutdiff.CauseMeta{
				ScenarioID: meta.ID, CauseCode: meta.CauseCode, Source: causeSource(*meta), TriggerID: meta.TriggerID, Message: meta.Description,
			}
		}
		policy := item.Policy
		if policy.ThresholdPx == 0 {
			policy.ThresholdPx = meta.DefaultThreshold
		}
		for i := range policy.Acceptances {
			policy.Acceptances[i].Axis = layoutdiff.NormalizeAxis(policy.Acceptances[i].Axis)
		}
		return layoutdiff.Compare(runID, &item.Before, &item.After, policy, cause)
	}
	return d
}

// causeSource 生成可定位到具体冲突的来源描述（含锁定素材版本）。
func causeSource(s scenarios.Scenario) string {
	if len(s.Assets) == 0 {
		return s.CauseCode
	}
	a := s.Assets[0]
	if s.ID == "font-replacement" {
		for _, candidate := range s.Assets {
			if candidate.Key == "font:lr-alt" {
				a = candidate
			}
		}
	}
	if s.ID == "async-block" {
		for _, candidate := range s.Assets {
			if candidate.Kind == "endpoint" {
				a = candidate
			}
		}
	}
	src := a.Name + " " + a.Version
	if a.SHA256 != "" {
		src += " sha256:" + a.SHA256[:12]
	}
	if a.Path != "" && a.Kind != "endpoint" {
		src += " (" + a.Path + ")"
	}
	return src
}

// DispatchConcurrent 并发执行全部 item，每完成一个就调用 emit 下发一次。
// 返回按请求顺序排列的事件切片，便于非流式接口与证据保存。
func (d *Dispatcher) DispatchConcurrent(ctx context.Context, req *DispatchRequest, emit func(ItemEvent)) []ItemEvent {
	events := make([]ItemEvent, 0, len(req.Items))
	var mu sync.Mutex
	ch := make(chan ItemEvent, len(req.Items))
	var wg sync.WaitGroup

	for _, item := range req.Items {
		wg.Add(1)
		go func(it DispatchItem) {
			defer wg.Done()
			ev := ItemEvent{RunID: req.RunID, ScenarioID: it.ScenarioID, DispatchedAt: time.Now().UTC()}
			if ctx.Err() != nil {
				ev.Type = "scenario-error"
				ev.Error = &APIError{Code: "CANCELLED", Message: "并发下发已取消"}
				ch <- ev
				return
			}
			meta, _ := d.Catalog.Get(it.ScenarioID)
			if it.InjectError {
				ev.Type = "scenario-error"
				ev.Error = &APIError{Code: "INJECTED_SCENARIO_FAILURE", Message: "故障注入：该并发场景结果下发失败"}
				ch <- ev
				return
			}
			res := d.CompareFn(req.RunID, it, &meta)
			ev.Type = "scenario-result"
			ev.Result = res
			ch <- ev
		}(item)
	}

	go func() {
		wg.Wait()
		close(ch)
	}()

	seq := 0
	for ev := range ch {
		ev.Seq = seq
		seq++
		mu.Lock()
		events = append(events, ev)
		mu.Unlock()
		if emit != nil {
			emit(ev)
		}
	}

	// 按请求顺序返回，稳定调用方处理。
	order := map[string]int{}
	for i, it := range req.Items {
		order[it.ScenarioID] = i
	}
	sortEventsByRequest(events, order)
	return events
}
