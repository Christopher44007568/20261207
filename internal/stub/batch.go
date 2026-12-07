package stub

import (
	"sync"
)

// BatchRequest 是批量确认请求；Items 即“选择范围”内待处理项，顺序即结果顺序。
type BatchRequest struct {
	RunID string          `json:"runId"`
	Items []SubmitRequest `json:"items"`
}

// BatchSummary 分别统计成功、失败与复用数量。
type BatchSummary struct {
	Total   int `json:"total"`
	Success int `json:"success"`
	Failed  int `json:"failed"`
	Reused  int `json:"reused"`
}

// BatchResult 保留与请求同序的逐项结果，成功项与失败项都不丢失。
type BatchResult struct {
	RunID   string       `json:"runId"`
	Results []Outcome    `json:"results"`
	Summary BatchSummary `json:"summary"`
}

// ProcessBatch 用有界 worker 池并发处理选择范围；结果按请求顺序返回，
// 并发修改不会让任何一项的成功/失败结果被覆盖。
func (s *Store) ProcessBatch(req BatchRequest) BatchResult {
	cfg := s.Config()
	workers := cfg.Concurrency
	if workers > len(req.Items) {
		workers = len(req.Items)
	}
	if workers < 1 {
		workers = 1
	}

	results := make([]Outcome, len(req.Items))
	jobs := make(chan int)
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				item := req.Items[idx]
				if item.RunID == "" {
					item.RunID = req.RunID
				}
				results[idx] = s.Process(item)
			}
		}()
	}
	for i := range req.Items {
		jobs <- i
	}
	close(jobs)
	wg.Wait()

	sum := BatchSummary{Total: len(results)}
	for _, out := range results {
		switch out.Status {
		case "success":
			sum.Success++
		case "failed":
			sum.Failed++
		}
		if out.Reused {
			sum.Reused++
		}
	}
	return BatchResult{RunID: req.RunID, Results: results, Summary: sum}
}
