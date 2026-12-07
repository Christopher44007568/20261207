package offlinepack

import (
	"net/http"
	"sync"
	"testing"
	"time"
)

func TestHTTPCancelExportJobReleasesTempResources(t *testing.T) {
	server, engine, httpServer := newTestServer(t)
	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	engine.Hooks.BeforeItem = func(itemID string) {
		if itemID == "qi-request" {
			once.Do(func() { close(started) })
			<-release
		}
	}

	status, startedBody := httpJSON(t, "POST", httpServer.URL+"/api/exports", map[string]any{})
	if status != 202 {
		t.Fatalf("start export status = %d body=%#v", status, startedBody)
	}
	jobMap, _ := startedBody["job"].(map[string]any)
	buildMap, _ := startedBody["build"].(map[string]any)
	jobID, _ := jobMap["id"].(string)
	buildID, _ := buildMap["id"].(string)
	if jobID == "" || buildID == "" {
		t.Fatalf("missing job/build ids: %#v", startedBody)
	}

	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("export worker did not reach first queue item")
	}

	status, cancelBody := httpJSON(t, "POST", httpServer.URL+"/api/jobs/"+jobID+"/cancel", nil)
	if status != http.StatusAccepted {
		t.Fatalf("cancel status = %d body=%#v", status, cancelBody)
	}
	close(release)

	job := waitJob(t, server, jobID)
	if job.Status != JobCanceled {
		t.Fatalf("job status = %s error=%s, want canceled", job.Status, job.Error)
	}
	build, err := engine.GetBuild(buildID)
	if err != nil {
		t.Fatalf("GetBuild: %v", err)
	}
	if build.Status != BuildCanceled {
		t.Fatalf("build status = %s, want canceled", build.Status)
	}
	entries, err := readDirNames(engine.MustResolve("tmp/builds"))
	if err != nil {
		t.Fatalf("read tmp builds: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("temp build directories remain after HTTP cancel: %v", entries)
	}
	if len(engine.State().Queue.Order) != 6 {
		t.Fatal("queue checklist was lost after HTTP cancel")
	}
}
