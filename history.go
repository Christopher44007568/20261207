package offlinepack

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"time"
)

// ArchiveExpired moves every expired material version into the explicit
// history area. Files are renamed, never deleted, and each move is recorded.
func (e *Engine) ArchiveExpired(now time.Time) ([]HistoryEntry, []ValidationRecord, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if now.IsZero() {
		now = e.now()
	}

	entries := make([]HistoryEntry, 0)
	affectedMaterials := map[string]struct{}{}
	for materialID, versions := range e.state.Versions {
		for i := range versions {
			version := &e.state.Versions[materialID][i]
			if version.ExpiresAt == nil || version.ExpiresAt.After(now) || version.State == VersionArchived {
				continue
			}
			source, err := e.Resolve(version.Path)
			if err != nil {
				return nil, nil, err
			}
			ext := filepath.Ext(version.Path)
			archivedName := fmt.Sprintf("%s-v%d-%s%s", safeName(materialID), version.Version, shortHash(version.SHA256), ext)
			archivedRel := filepath.ToSlash(filepath.Join(
				"history", now.UTC().Format("20060102"), archivedName,
			))
			target, err := e.Resolve(archivedRel)
			if err != nil {
				return nil, nil, err
			}
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return nil, nil, err
			}
			if err := os.Rename(source, target); err != nil {
				return nil, nil, fmt.Errorf("archive expired %s: %w", version.Path, err)
			}
			entry := HistoryEntry{
				ID:           "hist-" + materialID + "-v" + itoa(version.Version),
				MaterialID:   materialID,
				Version:      version.Version,
				OriginalPath: version.Path,
				ArchivedPath: archivedRel,
				SHA256:       version.SHA256,
				Size:         version.Size,
				Reason:       "expired",
				ExpiresAt:    version.ExpiresAt,
				ArchivedAt:   e.now(),
			}
			e.state.History = append(e.state.History, entry)
			version.State = VersionArchived
			version.ArchivedPath = archivedRel
			entries = append(entries, entry)
			affectedMaterials[materialID] = struct{}{}
		}
	}

	if err := writeJSONAtomic(e.MustResolve("history/manifest.json"), e.state.History); err != nil {
		return entries, nil, err
	}

	materialIDs := make([]string, 0, len(affectedMaterials))
	for id := range affectedMaterials {
		materialIDs = append(materialIDs, id)
	}
	sort.Strings(materialIDs)
	records := make([]ValidationRecord, 0)
	for _, materialID := range materialIDs {
		for _, instructionID := range dependentInstructionsLocked(e.state, materialID) {
			rec := e.validateInstructionLocked(instructionID, RecordExpireArchive, "")
			rec.MaterialID = materialID
			records = append(records, *rec)
		}
	}
	if err := e.saveState(e.state); err != nil {
		return entries, records, err
	}
	return entries, records, nil
}

func (e *Engine) HistoryManifestPath() string {
	return e.MustResolve("history/manifest.json")
}
