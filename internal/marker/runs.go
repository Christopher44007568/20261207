package marker

import "time"

func (s *Store) SaveRun(run *Run) (*Run, error) {
	if run == nil {
		return nil, ErrRunNotFound
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if run.ID == "" {
		run.ID = s.nextIDLocked("run")
	}
	if run.CreatedAt.IsZero() {
		run.CreatedAt = s.nowLocked()
	}
	if run.Kind == "" {
		run.Kind = "batch"
	}
	if len(run.BranchIDs) == 0 {
		for _, result := range run.Results {
			if result != nil {
				run.BranchIDs = append(run.BranchIDs, result.BranchID)
			}
		}
	}
	s.runs[run.ID] = run
	s.runOrder = append(s.runOrder, run.ID)
	return cloneRun(run), nil
}

func (s *Store) GetRun(id string) (*Run, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	run, ok := s.runs[id]
	if !ok {
		return nil, ErrRunNotFound
	}
	return cloneRun(run), nil
}

func (s *Store) ListRuns() []*Run {
	s.mu.RLock()
	defer s.mu.RUnlock()
	result := make([]*Run, 0, len(s.runOrder))
	for _, id := range s.runOrder {
		if run, ok := s.runs[id]; ok {
			result = append(result, cloneRun(run))
		}
	}
	return result
}

func FailedBranchIDs(run *Run) []string {
	if run == nil {
		return nil
	}
	result := make([]string, 0)
	for _, branch := range run.Results {
		if branch != nil && branch.State == "failed" {
			result = append(result, branch.BranchID)
		}
	}
	return result
}

func (s *Store) ApplyRun(runID string) (*Run, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	run, ok := s.runs[runID]
	if !ok {
		return nil, ErrRunNotFound
	}
	for _, result := range run.Results {
		if result == nil || result.State != "success" {
			continue
		}
		source := Source{
			Kind:  "simulator",
			Ref:   result.BranchID,
			Label: "并发模拟器：" + result.Name,
		}
		for _, item := range result.Items {
			key := run.ID + "|" + result.BranchID + "|" + item.ParagraphID
			if _, processed := s.appliedKeys[key]; processed {
				result.Skipped++
				continue
			}
			if _, err := s.applyLocked(item.ParagraphID, item.Status, source, item.Note); err != nil {
				return nil, err
			}
			s.appliedKeys[key] = struct{}{}
			result.Applied++
		}
	}
	return cloneRun(run), nil
}

func RunSummary(run *Run) (successBranches, failedBranches []*BranchResult) {
	if run == nil {
		return []*BranchResult{}, []*BranchResult{}
	}
	successBranches = make([]*BranchResult, 0)
	failedBranches = make([]*BranchResult, 0)
	for _, result := range run.Results {
		if result == nil {
			continue
		}
		if result.State == "success" {
			successBranches = append(successBranches, result)
		} else {
			failedBranches = append(failedBranches, result)
		}
	}
	return successBranches, failedBranches
}

func BranchTimeRange(results []*BranchResult) (time.Time, time.Time) {
	var start, finish time.Time
	for _, result := range results {
		if result == nil {
			continue
		}
		if start.IsZero() || result.StartedAt.Before(start) {
			start = result.StartedAt
		}
		if finish.IsZero() || result.FinishedAt.After(finish) {
			finish = result.FinishedAt
		}
	}
	return start, finish
}
