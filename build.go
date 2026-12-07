package offlinepack

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"time"
)

type ExportResult struct {
	BuildID        string            `json:"buildId"`
	Status         string            `json:"status"`
	ArtifactPath   string            `json:"artifactPath,omitempty"`
	Included       []string          `json:"included"`
	Failed         map[string]string `json:"failed"`
	Skipped        map[string]string `json:"skipped"`
	ReferenceCount int               `json:"referenceCount"`
	Reused         bool              `json:"reused"`
	Manifest       *Manifest         `json:"manifest,omitempty"`
}

func (e *Engine) CreateBuild() (*Build, error) {
	e.mu.Lock()
	now := e.now()
	id := newID("build")
	rel := filepath.ToSlash(filepath.Join("tmp", "builds", id))
	build := &Build{
		ID:         id,
		Status:     BuildRunning,
		Order:      append([]string(nil), e.state.Queue.Order...),
		StagingRel: rel,
		Processed:  []string{},
		Failed:     map[string]string{},
		Skipped:    map[string]string{},
		References: map[string]*ManifestReference{},
		Manifest:   newManifest(e.state.Queue.ID, id, buildOrderPlaceholder(e.state.Queue.Order)),
		CreatedAt:  now,
		UpdatedAt:  now,
	}
	packageDir := e.packageDir(build)
	if err := os.MkdirAll(packageDir, 0o755); err != nil {
		e.mu.Unlock()
		return nil, err
	}
	e.state.Builds[id] = build
	if err := e.saveState(e.state); err != nil {
		e.mu.Unlock()
		return nil, err
	}
	e.mu.Unlock()
	return cloneBuild(build), nil
}

func buildOrderPlaceholder(order []string) []string {
	return append([]string(nil), order...)
}

func newManifest(queueID, buildID string, order []string) *Manifest {
	return &Manifest{
		Format:      "offline-approval-material-package",
		Version:     1,
		QueueID:     queueID,
		BuildID:     buildID,
		GeneratedAt: time.Now(),
		Order:       append([]string(nil), order...),
		Items:       []ManifestItem{},
		References:  []ManifestReference{},
	}
}

func (e *Engine) buildDir(b *Build) string {
	return e.MustResolve(b.StagingRel)
}

func (e *Engine) packageDir(b *Build) string {
	return filepath.Join(e.buildDir(b), "package")
}

func (e *Engine) GetBuild(id string) (*Build, error) {
	e.mu.RLock()
	defer e.mu.RUnlock()
	b, ok := e.state.Builds[id]
	if !ok {
		return nil, fmt.Errorf("%w: build %s", ErrNotFound, id)
	}
	return cloneBuild(b), nil
}

// ProcessBuild processes queue order. Item-level failures are recorded on the
// build and do not stop later items. Already processed items are skipped, so
// resuming continues at the first unfinished/failed item.
func (e *Engine) ProcessBuild(ctx context.Context, buildID string) (*Build, error) {
	e.exportMu.Lock()
	defer e.exportMu.Unlock()

	snapshot := e.State()
	build := snapshot.Builds[buildID]
	if build == nil {
		return nil, fmt.Errorf("%w: build %s", ErrNotFound, buildID)
	}
	if build.Status == BuildCanceled {
		return build, fmt.Errorf("%w: build %s", ErrCanceled, buildID)
	}
	if build.Manifest == nil {
		build.Manifest = newManifest(snapshot.Queue.ID, buildID, build.Order)
	}
	if build.Failed == nil {
		build.Failed = map[string]string{}
	}
	if build.Skipped == nil {
		build.Skipped = map[string]string{}
	}
	if build.References == nil {
		build.References = map[string]*ManifestReference{}
	}
	if err := os.MkdirAll(e.packageDir(build), 0o755); err != nil {
		return build, err
	}

	if err := e.persistBuild(build); err != nil {
		return build, err
	}

	for _, itemID := range build.Order {
		if err := ctx.Err(); err != nil {
			return e.cancelBuild(build, err)
		}
		if containsString(build.Processed, itemID) {
			continue
		}
		if e.Hooks.BeforeItem != nil {
			e.Hooks.BeforeItem(itemID)
		}
		itemErr := e.processBuildItem(build, itemID)
		if e.Hooks.AfterItem != nil {
			e.Hooks.AfterItem(itemID, itemErr)
		}
		if ctxErr := ctx.Err(); ctxErr != nil {
			return e.cancelBuild(build, ctxErr)
		}
		if itemErr != nil {
			itemSnapshot, _ := e.GetQueueItem(itemID)
			message := itemErr.Error()
			if itemSnapshot != nil && itemSnapshot.Status == ItemBlocked {
				build.Skipped[itemID] = message
			} else {
				build.Failed[itemID] = message
			}
			_ = e.mutate(func(st *State) error {
				if item := st.Queue.Items[itemID]; item != nil {
					item.Attempts++
					item.UpdatedAt = e.now()
				}
				return nil
			})
		} else {
			delete(build.Failed, itemID)
			delete(build.Skipped, itemID)
		}
		build.UpdatedAt = e.now()
		syncManifestReferences(build)
		if err := e.persistBuild(build); err != nil {
			return build, err
		}
	}

	if err := ctx.Err(); err != nil {
		return e.cancelBuild(build, err)
	}
	if len(build.Failed) > 0 || len(build.Skipped) > 0 {
		build.Status = BuildPartial
	} else {
		build.Status = BuildProcessed
	}
	build.UpdatedAt = e.now()
	syncManifestReferences(build)
	build.Manifest.GeneratedAt = e.now()
	manifestPath := filepath.Join(e.packageDir(build), "manifest.json")
	if err := writeJSONAtomic(manifestPath, build.Manifest); err != nil {
		build.Status = BuildFailed
		_ = e.persistBuild(build)
		return build, err
	}
	if err := e.persistBuild(build); err != nil {
		return build, err
	}
	return cloneBuild(build), nil
}

func (e *Engine) ResumeBuild(ctx context.Context, buildID string) (*Build, error) {
	return e.ProcessBuild(ctx, buildID)
}

func (e *Engine) cancelBuild(build *Build, cause error) (*Build, error) {
	staging := e.MustResolve(build.StagingRel)
	removeAllQuiet(staging)
	now := e.now()
	build.Status = BuildCanceled
	build.CanceledAt = &now
	build.StagingRel = ""
	build.UpdatedAt = now
	rec := ValidationRecord{
		ID: newID("rec"), At: now, Reason: RecordExport, BuildID: build.ID,
		OK: false, Checks: []CheckResult{{Code: "export_canceled", OK: false, Message: "用户取消导出，临时资源已释放，队列清单保留"}},
		Message: "export canceled",
	}
	err := e.mutate(func(st *State) error {
		st.Builds[build.ID] = build
		st.Records = append(st.Records, rec)
		return nil
	})
	if err != nil {
		return build, err
	}
	return cloneBuild(build), fmt.Errorf("%w: %s", ErrCanceled, cause.Error())
}

func (e *Engine) persistBuild(build *Build) error {
	return e.mutate(func(st *State) error {
		st.Builds[build.ID] = build
		return nil
	})
}

func syncManifestReferences(build *Build) {
	if build.Manifest == nil {
		return
	}
	refs := make([]*ManifestReference, 0, len(build.References))
	for _, ref := range build.References {
		refs = append(refs, ref)
	}
	sort.Slice(refs, func(i, j int) bool { return refs[i].Key < refs[j].Key })
	out := make([]ManifestReference, 0, len(refs))
	for _, ref := range refs {
		used := append([]string(nil), ref.UsedBy...)
		sort.Strings(used)
		ref.UsedBy = used
		out = append(out, *ref)
	}
	build.Manifest.References = out
}

func containsString(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func cloneBuild(in *Build) *Build {
	if in == nil {
		return nil
	}
	out := *in
	out.Order = append([]string(nil), in.Order...)
	out.Processed = append([]string(nil), in.Processed...)
	out.Failed = cloneStringMap(in.Failed)
	out.Skipped = cloneStringMap(in.Skipped)
	out.References = make(map[string]*ManifestReference, len(in.References))
	for key, ref := range in.References {
		cp := *ref
		cp.UsedBy = append([]string(nil), ref.UsedBy...)
		out.References[key] = &cp
	}
	if in.Manifest != nil {
		m := *in.Manifest
		m.Order = append([]string(nil), in.Manifest.Order...)
		m.Items = append([]ManifestItem(nil), in.Manifest.Items...)
		m.References = append([]ManifestReference(nil), in.Manifest.References...)
		out.Manifest = &m
	}
	return &out
}
