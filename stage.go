package offlinepack

import (
	"fmt"
	"path/filepath"
)

func (e *Engine) GetQueueItem(itemID string) (*QueueItem, error) {
	e.mu.RLock()
	defer e.mu.RUnlock()
	item, ok := e.state.Queue.Items[itemID]
	if !ok {
		return nil, fmt.Errorf("%w: queue item %s", ErrNotFound, itemID)
	}
	cp := *item
	return &cp, nil
}

func (e *Engine) QueueView() Queue {
	state := e.State()
	return state.Queue
}

func (e *Engine) processBuildItem(build *Build, itemID string) error {
	record, err := e.ValidateInstruction(instructionIDForQueue(e, itemID), RecordExport, build.ID)
	if err != nil {
		return err
	}
	if !record.OK {
		return fmt.Errorf("%s", record.Message)
	}

	state := e.State()
	queueItem := state.Queue.Items[itemID]
	if queueItem == nil {
		return fmt.Errorf("%w: queue item %s", ErrNotFound, itemID)
	}
	instruction := state.Instructions[queueItem.InstructionID]
	if instruction == nil {
		return fmt.Errorf("%w: instruction %s", ErrNotFound, queueItem.InstructionID)
	}

	position := indexOfString(build.Order, itemID) + 1
	if position <= 0 {
		position = len(build.Manifest.Items) + 1
	}
	packageDir := e.packageDir(build)
	instructionExt := filepath.Ext(instruction.BodyPath)
	instructionRel := fmt.Sprintf("instructions/%02d-%s%s", position, safeName(instruction.ID), instructionExt)
	instructionTarget := filepath.Join(packageDir, filepath.FromSlash(instructionRel))
	instructionSource, err := e.Resolve(instruction.BodyPath)
	if err != nil {
		return err
	}
	if _, _, err := copyHashed(instructionSource, instructionTarget); err != nil {
		return fmt.Errorf("读取审批说明失败：%w", err)
	}

	manifestItem := ManifestItem{
		QueueItemID:     itemID,
		InstructionID:   instruction.ID,
		ApprovalNo:      instruction.ApprovalNo,
		Position:        position,
		InstructionPath: instructionRel,
		References:      make([]ReferenceUse, 0, len(instruction.References)),
	}

	for _, ref := range instruction.References {
		key := ref.Key()
		reference, exists := build.References[key]
		if !exists {
			version := findVersion(state.Versions[ref.MaterialID], ref.Version)
			if version == nil {
				return fmt.Errorf("引用版本缺失：%s", key)
			}
			materialExt := filepath.Ext(version.Path)
			materialRel := fmt.Sprintf(
				"materials/%s-v%d-%s%s",
				safeName(ref.MaterialID), ref.Version, shortHash(version.SHA256), materialExt,
			)
			materialTarget := filepath.Join(packageDir, filepath.FromSlash(materialRel))
			materialSource, err := e.Resolve(version.Path)
			if err != nil {
				return fmt.Errorf("附件读取失败 %s：%w", key, err)
			}
			sum, size, err := copyHashed(materialSource, materialTarget)
			if err != nil {
				return fmt.Errorf("附件读取失败 %s：%w", key, err)
			}
			if sum != version.SHA256 || size != version.Size {
				return fmt.Errorf("附件复制后校验不一致：%s", key)
			}
			reference = &ManifestReference{
				Key:         key,
				MaterialID:  ref.MaterialID,
				Version:     ref.Version,
				PackagePath: materialRel,
				SHA256:      sum,
				Size:        size,
				MIMEType:    version.MIMEType,
				UsedBy:      []string{instruction.ID},
			}
			build.References[key] = reference
		} else if !containsString(reference.UsedBy, instruction.ID) {
			reference.UsedBy = append(reference.UsedBy, instruction.ID)
		}
		manifestItem.References = append(manifestItem.References, ReferenceUse{
			Reference:   ref,
			PackagePath: reference.PackagePath,
		})
	}

	build.Manifest.Items = append(build.Manifest.Items, manifestItem)
	build.Processed = append(build.Processed, itemID)
	return nil
}

func instructionIDForQueue(e *Engine, itemID string) string {
	item, err := e.GetQueueItem(itemID)
	if err != nil || item == nil {
		return ""
	}
	return item.InstructionID
}

func findVersion(versions []MaterialVersion, version int) *MaterialVersion {
	for i := range versions {
		if versions[i].Version == version {
			return &versions[i]
		}
	}
	return nil
}

func indexOfString(values []string, want string) int {
	for i, value := range values {
		if value == want {
			return i
		}
	}
	return -1
}
