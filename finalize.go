package offlinepack

import (
	"archive/zip"
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"time"
)

var ErrNothingToExport = fmt.Errorf("没有可进入完成包的已确认项")

func (e *Engine) Export(ctx context.Context) (*ExportResult, error) {
	build, err := e.CreateBuild()
	if err != nil {
		return nil, err
	}
	build, err = e.ProcessBuild(ctx, build.ID)
	if err != nil {
		return nil, err
	}
	return e.FinalizeBuild(build.ID)
}

func (e *Engine) CancelBuild(id string) error {
	e.exportMu.Lock()
	defer e.exportMu.Unlock()
	build, err := e.GetBuild(id)
	if err != nil {
		return err
	}
	if build.Status == BuildFinalized {
		return fmt.Errorf("%w: build already finalized", ErrConflict)
	}
	if build.StagingRel != "" {
		removeAllQuiet(e.MustResolve(build.StagingRel))
	}
	now := e.now()
	return e.mutate(func(st *State) error {
		b := st.Builds[id]
		b.Status = BuildCanceled
		b.CanceledAt = &now
		b.StagingRel = ""
		b.UpdatedAt = now
		st.Records = append(st.Records, ValidationRecord{
			ID: newID("rec"), At: now, Reason: RecordExport, BuildID: id, OK: false,
			Checks:  []CheckResult{{Code: "export_canceled", OK: false, Message: "用户取消导出，临时资源已释放"}},
			Message: "export canceled",
		})
		return nil
	})
}

func (e *Engine) FinalizeBuild(buildID string) (*ExportResult, error) {
	e.exportMu.Lock()
	defer e.exportMu.Unlock()

	snapshot := e.State()
	build := snapshot.Builds[buildID]
	if build == nil {
		return nil, fmt.Errorf("%w: build %s", ErrNotFound, buildID)
	}
	if build.Status == BuildCanceled {
		return nil, fmt.Errorf("%w: build %s", ErrCanceled, buildID)
	}
	if build.Status == BuildFinalized && build.ArtifactRel != "" {
		artifactAbs := e.MustResolve(build.ArtifactRel)
		if _, err := os.Stat(artifactAbs); err == nil {
			return e.resultFromBuild(build, true), nil
		}
	}
	if len(build.Processed) == 0 {
		now := e.now()
		_ = e.mutate(func(st *State) error {
			b := st.Builds[buildID]
			b.Status = BuildFailed
			b.UpdatedAt = now
			st.Records = append(st.Records, ValidationRecord{
				ID: newID("rec"), At: now, Reason: RecordExport, BuildID: buildID, OK: false,
				Checks:  []CheckResult{{Code: "nothing_to_export", OK: false, Message: ErrNothingToExport.Error()}},
				Message: ErrNothingToExport.Error(),
			})
			return nil
		})
		return nil, ErrNothingToExport
	}

	syncManifestReferences(build)
	build.Manifest.Order = append([]string(nil), build.Order...)
	build.Manifest.GeneratedAt = e.now()
	manifestPath := filepath.Join(e.packageDir(build), "manifest.json")
	if err := writeJSONAtomic(manifestPath, build.Manifest); err != nil {
		return nil, err
	}

	artifactRel := filepath.ToSlash(filepath.Join("exports", buildID+".zip"))
	artifactAbs := e.MustResolve(artifactRel)
	if err := os.MkdirAll(filepath.Dir(artifactAbs), 0o755); err != nil {
		return nil, err
	}
	tempZip, err := os.CreateTemp(e.MustResolve("tmp"), "export-*.zip")
	if err != nil {
		return nil, err
	}
	tempZipPath := tempZip.Name()
	defer os.Remove(tempZipPath)

	zw := zip.NewWriter(tempZip)
	if err := addZipFile(zw, manifestPath, "manifest.json"); err != nil {
		_ = zw.Close()
		_ = tempZip.Close()
		return nil, err
	}
	files := make([]string, 0)
	for _, item := range build.Manifest.Items {
		files = append(files, item.InstructionPath)
	}
	for _, ref := range build.Manifest.References {
		files = append(files, ref.PackagePath)
	}
	for _, relPath := range uniqueSorted(files) {
		diskPath := filepath.Join(e.packageDir(build), filepath.FromSlash(relPath))
		if err := addZipFile(zw, diskPath, relPath); err != nil {
			_ = zw.Close()
			_ = tempZip.Close()
			return nil, fmt.Errorf("添加 %s 到压缩包失败：%w", relPath, err)
		}
	}
	if err := zw.Close(); err != nil {
		_ = tempZip.Close()
		return nil, err
	}
	if err := tempZip.Close(); err != nil {
		return nil, err
	}
	if err := os.Rename(tempZipPath, artifactAbs); err != nil {
		return nil, err
	}
	artifactHash, _, err := hashFile(artifactAbs)
	if err != nil {
		return nil, err
	}

	stagingAbs := e.MustResolve(build.StagingRel)
	removeAllQuiet(stagingAbs)
	now := e.now()
	build.Status = BuildFinalized
	build.ArtifactRel = artifactRel
	build.ArtifactSHA256 = artifactHash
	build.StagingRel = ""
	build.FinalizedAt = &now
	build.UpdatedAt = now

	result := e.resultFromBuild(build, false)
	err = e.mutate(func(st *State) error {
		st.Builds[buildID] = build
		for _, itemID := range build.Processed {
			item := st.Queue.Items[itemID]
			if item == nil {
				continue
			}
			item.Status = ItemCompleted
			item.LastBuildID = buildID
			item.IncludedInBuildID = buildID
			item.LastError = ""
			item.UpdatedAt = now
		}
		st.Records = append(st.Records, ValidationRecord{
			ID: newID("rec"), At: now, Reason: RecordExport, BuildID: buildID, OK: true,
			Checks: []CheckResult{{
				Code: "package_finalized", OK: true,
				Message: fmt.Sprintf("已打包 %d 个队列项、%d 个去重引用", len(build.Processed), len(build.References)),
			}},
			Message: fmt.Sprintf("package finalized: %d items, %d references", len(build.Processed), len(build.References)),
		})
		return e.saveState(st)
	})
	if err != nil {
		return result, err
	}
	return result, nil
}

func (e *Engine) resultFromBuild(build *Build, reused bool) *ExportResult {
	included := append([]string(nil), build.Processed...)
	sort.Strings(included)
	return &ExportResult{
		BuildID:        build.ID,
		Status:         build.Status,
		ArtifactPath:   build.ArtifactRel,
		Included:       included,
		Failed:         cloneStringMap(build.Failed),
		Skipped:        cloneStringMap(build.Skipped),
		ReferenceCount: len(build.References),
		Reused:         reused,
		Manifest:       build.Manifest,
	}
}

func addZipFile(zw *zip.Writer, diskPath, arcPath string) error {
	file, err := os.Open(diskPath)
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	header, err := zip.FileInfoHeader(info)
	if err != nil {
		return err
	}
	header.Name = filepath.ToSlash(arcPath)
	header.Method = zip.Deflate
	writer, err := zw.CreateHeader(header)
	if err != nil {
		return err
	}
	_, err = io.Copy(writer, file)
	return err
}

func uniqueSorted(values []string) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(values))
	for _, value := range values {
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	sort.Strings(out)
	return out
}

var _ = time.Now
