package offlinepack

import (
	"context"
	"errors"
	"sync"
	"time"
)

const (
	JobRunning   = "running"
	JobSucceeded = "succeeded"
	JobFailed    = "failed"
	JobCanceled  = "canceled"
)

type Job struct {
	ID        string        `json:"id"`
	BuildID   string        `json:"buildId"`
	Status    string        `json:"status"`
	Error     string        `json:"error,omitempty"`
	Result    *ExportResult `json:"result,omitempty"`
	CreatedAt time.Time     `json:"createdAt"`
	UpdatedAt time.Time     `json:"updatedAt"`

	cancel context.CancelFunc
	done   chan struct{}
}

func (j *Job) snapshot() Job {
	if j == nil {
		return Job{}
	}
	return *j
}

type JobManager struct {
	mu          sync.Mutex
	jobs        map[string]*Job
	jobsByBuild map[string]string
}

func NewJobManager() *JobManager {
	return &JobManager{
		jobs:        map[string]*Job{},
		jobsByBuild: map[string]string{},
	}
}

func (m *JobManager) StartBuildJob(engine *Engine, buildID string) Job {
	ctx, cancel := context.WithCancel(context.Background())
	now := time.Now()
	job := &Job{
		ID:        newID("job"),
		BuildID:   buildID,
		Status:    JobRunning,
		CreatedAt: now,
		UpdatedAt: now,
		cancel:    cancel,
		done:      make(chan struct{}),
	}
	m.mu.Lock()
	m.jobs[job.ID] = job
	m.jobsByBuild[buildID] = job.ID
	m.mu.Unlock()

	go func() {
		defer close(job.done)
		build, err := engine.ProcessBuild(ctx, buildID)
		var result *ExportResult
		if err == nil {
			result, err = engine.FinalizeBuild(build.ID)
		}
		m.finish(job.ID, result, err)
	}()
	return job.snapshot()
}

func (m *JobManager) Get(id string) (Job, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	job, ok := m.jobs[id]
	if !ok {
		return Job{}, false
	}
	return job.snapshot(), true
}

func (m *JobManager) Cancel(id string) bool {
	m.mu.Lock()
	job, ok := m.jobs[id]
	if !ok || job.cancel == nil {
		m.mu.Unlock()
		return false
	}
	cancel := job.cancel
	m.mu.Unlock()
	cancel()
	return true
}

func (m *JobManager) CancelBuild(buildID string) bool {
	m.mu.Lock()
	jobID, ok := m.jobsByBuild[buildID]
	m.mu.Unlock()
	if !ok {
		return false
	}
	return m.Cancel(jobID)
}

func (m *JobManager) finish(jobID string, result *ExportResult, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	job, ok := m.jobs[jobID]
	if !ok {
		return
	}
	job.UpdatedAt = time.Now()
	if err != nil {
		if errors.Is(err, ErrCanceled) {
			job.Status = JobCanceled
		} else {
			job.Status = JobFailed
		}
		job.Error = err.Error()
		return
	}
	job.Status = JobSucceeded
	job.Result = result
}
