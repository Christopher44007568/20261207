package server

import (
	"net/http"

	"readingmarker/internal/marker"
	"readingmarker/internal/sim"
)

type simulateRunRequest struct {
	Tasks   []marker.BranchTask `json:"tasks"`
	Attempt int                 `json:"attempt"`
}

func (s *Server) runSimulator(w http.ResponseWriter, r *http.Request) {
	var request simulateRunRequest
	_ = decodeBody(r, &request)
	tasks := request.Tasks
	if len(tasks) == 0 {
		tasks = sim.DefaultBranches()
	}
	run := sim.Dispatch(s.store.Document(), tasks, sim.Options{Attempt: request.Attempt})
	saved, err := s.store.SaveRun(run)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	applied, err := s.store.ApplyRun(saved.ID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if err := s.persist(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "PERSIST_FAILED", err.Error())
		return
	}
	success, failed := marker.RunSummary(applied)
	writeJSON(w, http.StatusOK, map[string]any{
		"run":             applied,
		"successBranches": success,
		"failedBranches":  failed,
		"differences":     applied.Differences,
		"apiVersion":      sim.APIVersion,
	})
}

func (s *Server) retryRun(w http.ResponseWriter, r *http.Request) {
	parent, err := s.store.GetRun(r.PathValue("id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	tasks := sim.RetryTasks(parent)
	if len(tasks) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{
			"run":              parent,
			"parentId":         parent.ID,
			"retriedBranchIds": []string{},
			"message":          "没有需要补做的失败分支",
		})
		return
	}
	run := sim.Dispatch(s.store.Document(), tasks, sim.Options{Attempt: 2})
	run.Kind = "retry"
	run.ParentID = parent.ID
	run.RetriedBranchIDs = marker.FailedBranchIDs(parent)
	saved, err := s.store.SaveRun(run)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	applied, err := s.store.ApplyRun(saved.ID)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if err := s.persist(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "PERSIST_FAILED", err.Error())
		return
	}
	success, failed := marker.RunSummary(applied)
	writeJSON(w, http.StatusOK, map[string]any{
		"run":              applied,
		"parentId":         parent.ID,
		"retriedBranchIds": run.RetriedBranchIDs,
		"successBranches":  success,
		"failedBranches":   failed,
		"differences":      applied.Differences,
	})
}

func (s *Server) listRuns(w http.ResponseWriter, r *http.Request) {
	runs := s.store.ListRuns()
	writeJSON(w, http.StatusOK, map[string]any{"runs": runs, "count": len(runs)})
}

func (s *Server) getRun(w http.ResponseWriter, r *http.Request) {
	run, err := s.store.GetRun(r.PathValue("id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"run": run})
}
