package marker

import (
	"fmt"
	"sort"
)

type MergeRequest struct {
	SessionID   string      `json:"sessionId,omitempty"`
	ParagraphID string      `json:"paragraphId"`
	Editor      Draft       `json:"editor"`
	Incoming    MergeChange `json:"incoming"`
}

func (s *Store) BackgroundMerge(request MergeRequest) (*Conflict, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.doc.Paragraph(request.ParagraphID); !ok {
		return nil, ErrParagraphUnknown
	}
	if !request.Incoming.Status.Valid() || request.Incoming.Status == StatusUnmarked {
		return nil, fmt.Errorf("%w: incoming %q", ErrUnknownStatus, request.Incoming.Status)
	}

	editor := request.Editor
	if request.SessionID != "" {
		session, ok := s.sessions[request.SessionID]
		if !ok {
			return nil, ErrSessionNotFound
		}
		if stored, exists := session.Drafts[request.ParagraphID]; exists && (!editor.Status.Valid() || editor.Status == StatusUnmarked) {
			editor = stored
		}
		if editor.Status.Valid() && editor.Status != StatusUnmarked {
			editor.UpdatedAt = s.nowLocked()
			session.Drafts[request.ParagraphID] = editor
			session.EditorParagraph = request.ParagraphID
			session.UpdatedAt = editor.UpdatedAt
		}
	}
	if !editor.Status.Valid() || editor.Status == StatusUnmarked {
		editor.Status = StatusReview
	}

	var base *Mark
	if existing, ok := s.marks[request.ParagraphID]; ok {
		baseClone := cloneMark(existing)
		base = &baseClone
	}
	baseStatus := StatusUnmarked
	baseNote := ""
	if base != nil {
		baseStatus = base.Status
		baseNote = base.Note
	}

	reasons := make([]string, 0, 2)
	if editor.Status != baseStatus && request.Incoming.Status != baseStatus && editor.Status != request.Incoming.Status {
		reasons = append(reasons, "status")
	}
	if editor.Note != baseNote && request.Incoming.Note != baseNote && editor.Note != request.Incoming.Note {
		reasons = append(reasons, "note")
	}
	if len(reasons) == 0 {
		reasons = append(reasons, "concurrent-change")
	}

	conflict := &Conflict{
		ID:          s.nextIDLocked("conflict"),
		SessionID:   request.SessionID,
		ParagraphID: request.ParagraphID,
		CreatedAt:   s.nowLocked(),
		Base:        base,
		Editor:      editor,
		Incoming:    request.Incoming,
		Reason:      "both-changed:" + joinReasons(reasons),
	}
	s.conflicts[conflict.ID] = conflict
	clone := *conflict
	if conflict.Base != nil {
		baseClone := cloneMark(conflict.Base)
		clone.Base = &baseClone
	}
	return &clone, nil
}

func joinReasons(values []string) string {
	result := ""
	for i, value := range values {
		if i > 0 {
			result += ","
		}
		result += value
	}
	return result
}

func (s *Store) Conflicts() []*Conflict {
	s.mu.RLock()
	defer s.mu.RUnlock()
	result := make([]*Conflict, 0, len(s.conflicts))
	for _, conflict := range s.conflicts {
		clone := *conflict
		if conflict.Base != nil {
			baseClone := cloneMark(conflict.Base)
			clone.Base = &baseClone
		}
		result = append(result, &clone)
	}
	sort.SliceStable(result, func(i, j int) bool { return result[i].CreatedAt.Before(result[j].CreatedAt) })
	return result
}

func (s *Store) ResolveConflict(id, choice string) (*Conflict, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	conflict, ok := s.conflicts[id]
	if !ok {
		return nil, ErrConflictNotFound
	}
	if conflict.Resolved {
		return nil, ErrConflictResolved
	}
	resolution := normalizeConflictChoice(choice)
	now := s.nowLocked()
	conflict.Resolved = true
	conflict.Resolution = resolution
	conflict.ResolvedAt = &now

	if resolution == "background" {
		if _, err := s.applyLocked(conflict.ParagraphID, conflict.Incoming.Status, conflict.Incoming.Source, conflict.Incoming.Note); err != nil {
			return nil, err
		}
		if conflict.SessionID != "" {
			if session, exists := s.sessions[conflict.SessionID]; exists {
				delete(session.Drafts, conflict.ParagraphID)
			}
		}
	}
	clone := *conflict
	if conflict.Base != nil {
		baseClone := cloneMark(conflict.Base)
		clone.Base = &baseClone
	}
	return &clone, nil
}

func normalizeConflictChoice(choice string) string {
	switch choice {
	case "editor", "keep-editor", "保留编辑内容", "resolve-editor":
		return "editor"
	case "background", "incoming", "use-background", "采用后台值":
		return "background"
	default:
		return choice
	}
}

func (s *Store) ProtectiveDraft(sessionID, paragraphID string) (Draft, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.sessionDraftLocked(sessionID, paragraphID)
}
