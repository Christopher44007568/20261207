package offlinepack

import (
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

var (
	ErrNotFound   = fmt.Errorf("not found")
	ErrConflict   = fmt.Errorf("conflict")
	ErrBadRequest = fmt.Errorf("invalid request")
)

type AddMaterialInput struct {
	ID        string
	Kind      string
	Title     string
	Content   []byte
	FileName  string
	MIMEType  string
	Confirmed bool
	ExpiresAt *time.Time
	Metadata  map[string]string
}

type ReplaceMaterialInput struct {
	Content   []byte
	FileName  string
	MIMEType  string
	Confirmed bool
	ExpiresAt *time.Time
}

type AddInstructionInput struct {
	ID         string
	ApprovalNo string
	Title      string
	Body       []byte
	FileName   string
	References []Reference
	Confirmed  bool
	Metadata   map[string]string
}

func (e *Engine) AddMaterial(in AddMaterialInput) (*MaterialVersion, error) {
	if strings.TrimSpace(in.ID) == "" || strings.TrimSpace(in.Title) == "" {
		return nil, fmt.Errorf("%w: material id and title are required", ErrBadRequest)
	}
	if in.Kind != KindDocument && in.Kind != KindAttachment {
		return nil, fmt.Errorf("%w: material kind must be document or attachment", ErrBadRequest)
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, exists := e.state.Materials[in.ID]; exists {
		return nil, fmt.Errorf("%w: material %s already exists", ErrConflict, in.ID)
	}
	now := e.now()
	ext := extensionFor(in.FileName, in.MIMEType)
	rel := fmt.Sprintf("materials/%s/v1%s", safeName(in.ID), ext)
	path, err := e.Resolve(rel)
	if err != nil {
		return nil, err
	}
	if err := writeBytesAtomic(path, in.Content, 0o644); err != nil {
		return nil, err
	}
	version := &MaterialVersion{
		MaterialID: in.ID, Version: 1, Title: in.Title, Kind: in.Kind,
		Path: rel, SHA256: hashBytes(in.Content), Size: int64(len(in.Content)),
		MIMEType: in.MIMEType, Confirmed: in.Confirmed, State: VersionActive,
		ExpiresAt: in.ExpiresAt, CreatedAt: now,
	}
	material := &Material{
		ID: in.ID, Kind: in.Kind, Title: in.Title, CurrentVersion: 1,
		Confirmed: in.Confirmed, Metadata: in.Metadata, CreatedAt: now, UpdatedAt: now,
	}
	e.state.Materials[in.ID] = material
	e.state.Versions[in.ID] = []MaterialVersion{*version}
	if err := e.saveState(e.state); err != nil {
		return nil, err
	}
	return version, nil
}

func (e *Engine) ReplaceMaterial(id string, in ReplaceMaterialInput) (*MaterialVersion, []string, []ValidationRecord, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	material, ok := e.state.Materials[id]
	if !ok {
		return nil, nil, nil, fmt.Errorf("%w: material %s", ErrNotFound, id)
	}
	now := e.now()
	newVersion := material.CurrentVersion + 1
	ext := extensionFor(in.FileName, in.MIMEType)
	rel := fmt.Sprintf("materials/%s/v%d%s", safeName(id), newVersion, ext)
	path, err := e.Resolve(rel)
	if err != nil {
		return nil, nil, nil, err
	}
	if err := writeBytesAtomic(path, in.Content, 0o644); err != nil {
		return nil, nil, nil, err
	}
	for i := range e.state.Versions[id] {
		v := &e.state.Versions[id][i]
		if v.State == VersionActive {
			v.State = VersionSuperseded
		}
	}
	version := MaterialVersion{
		MaterialID: id, Version: newVersion, Title: material.Title, Kind: material.Kind,
		Path: rel, SHA256: hashBytes(in.Content), Size: int64(len(in.Content)),
		MIMEType: in.MIMEType, Confirmed: in.Confirmed, State: VersionActive,
		ExpiresAt: in.ExpiresAt, CreatedAt: now,
	}
	e.state.Versions[id] = append(e.state.Versions[id], version)
	material.CurrentVersion = newVersion
	material.Confirmed = in.Confirmed
	material.UpdatedAt = now

	affected := dependentInstructionsLocked(e.state, id)
	records := make([]ValidationRecord, 0, len(affected))
	for _, instructionID := range affected {
		rec := e.validateInstructionLocked(instructionID, RecordMaterialReplace, "")
		rec.MaterialID = id
		rec.Version = newVersion
		records = append(records, *rec)
	}
	if err := e.saveState(e.state); err != nil {
		return nil, nil, nil, err
	}
	return &version, affected, records, nil
}

func (e *Engine) AddInstruction(in AddInstructionInput) (*Instruction, error) {
	if strings.TrimSpace(in.ID) == "" || strings.TrimSpace(in.Title) == "" {
		return nil, fmt.Errorf("%w: instruction id and title are required", ErrBadRequest)
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, exists := e.state.Instructions[in.ID]; exists {
		return nil, fmt.Errorf("%w: instruction %s already exists", ErrConflict, in.ID)
	}
	ext := extensionFor(in.FileName, "text/markdown")
	rel := "instructions/" + safeName(in.ID) + ext
	path, err := e.Resolve(rel)
	if err != nil {
		return nil, err
	}
	if err := writeBytesAtomic(path, in.Body, 0o644); err != nil {
		return nil, err
	}
	now := e.now()
	ins := &Instruction{
		ID: in.ID, ApprovalNo: in.ApprovalNo, Title: in.Title, BodyPath: rel,
		References: append([]Reference(nil), in.References...), Confirmed: in.Confirmed,
		Metadata: in.Metadata, CreatedAt: now, UpdatedAt: now,
	}
	e.state.Instructions[in.ID] = ins
	if err := e.saveState(e.state); err != nil {
		return nil, err
	}
	return ins, nil
}

func (e *Engine) AddQueueItem(itemID, instructionID string) (*QueueItem, error) {
	if strings.TrimSpace(itemID) == "" || strings.TrimSpace(instructionID) == "" {
		return nil, fmt.Errorf("%w: queue item and instruction ids are required", ErrBadRequest)
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, ok := e.state.Instructions[instructionID]; !ok {
		return nil, fmt.Errorf("%w: instruction %s", ErrNotFound, instructionID)
	}
	if _, exists := e.state.Queue.Items[itemID]; exists {
		return nil, fmt.Errorf("%w: queue item %s already exists", ErrConflict, itemID)
	}
	for _, item := range e.state.Queue.Items {
		if item.InstructionID == instructionID {
			return nil, fmt.Errorf("%w: instruction %s already queued", ErrConflict, instructionID)
		}
	}
	now := e.now()
	item := &QueueItem{ID: itemID, InstructionID: instructionID, Status: ItemPending, UpdatedAt: now}
	e.state.Queue.Items[itemID] = item
	e.state.Queue.Order = append(e.state.Queue.Order, itemID)
	e.state.Queue.UpdatedAt = now
	if err := e.saveState(e.state); err != nil {
		return nil, err
	}
	return item, nil
}

func (e *Engine) Reorder(order []string) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if len(order) != len(e.state.Queue.Items) {
		return fmt.Errorf("%w: order must contain all %d queue items", ErrBadRequest, len(e.state.Queue.Items))
	}
	seen := make(map[string]bool, len(order))
	for _, id := range order {
		if seen[id] {
			return fmt.Errorf("%w: duplicate queue item %s", ErrBadRequest, id)
		}
		seen[id] = true
		if _, ok := e.state.Queue.Items[id]; !ok {
			return fmt.Errorf("%w: unknown queue item %s", ErrNotFound, id)
		}
	}
	e.state.Queue.Order = append([]string(nil), order...)
	e.state.Queue.UpdatedAt = e.now()
	return e.saveState(e.state)
}

func (e *Engine) MoveQueueItem(itemID string, position int) error {
	e.mu.RLock()
	order := append([]string(nil), e.state.Queue.Order...)
	e.mu.RUnlock()
	from := -1
	for i, id := range order {
		if id == itemID {
			from = i
			break
		}
	}
	if from < 0 {
		return fmt.Errorf("%w: queue item %s", ErrNotFound, itemID)
	}
	if position < 0 || position >= len(order) {
		return fmt.Errorf("%w: position out of range", ErrBadRequest)
	}
	moved := order[from]
	order = append(order[:from], order[from+1:]...)
	order = append(order[:position], append([]string{moved}, order[position:]...)...)
	return e.Reorder(order)
}

func dependentInstructionsLocked(state *State, materialID string) []string {
	ids := make([]string, 0)
	for id, ins := range state.Instructions {
		for _, ref := range ins.References {
			if ref.MaterialID == materialID {
				ids = append(ids, id)
				break
			}
		}
	}
	sort.Strings(ids)
	return ids
}

func queueItemByInstructionLocked(q *Queue, instructionID string) *QueueItem {
	for _, item := range q.Items {
		if item.InstructionID == instructionID {
			return item
		}
	}
	return nil
}

func extensionFor(fileName, mimeType string) string {
	if ext := strings.ToLower(filepath.Ext(fileName)); ext != "" {
		if !strings.HasPrefix(ext, ".") {
			ext = "." + ext
		}
		return ext
	}
	switch strings.ToLower(mimeType) {
	case "application/pdf":
		return ".pdf"
	case "image/jpeg":
		return ".jpg"
	case "image/png":
		return ".png"
	case "text/markdown":
		return ".md"
	case "text/plain":
		return ".txt"
	default:
		return ".bin"
	}
}
