package marker

import (
	"fmt"
	"sort"
)

func (s *Store) BeginSession() (*Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, session := range s.sessions {
		if session.Active {
			return cloneSession(session), nil
		}
	}
	session := &Session{
		ID:           s.nextIDLocked("sess"),
		CreatedAt:    s.nowLocked(),
		UpdatedAt:    s.nowLocked(),
		Active:       true,
		BaseRevision: s.revision,
		Drafts:       make(map[string]Draft),
	}
	s.sessions[session.ID] = session
	return cloneSession(session), nil
}

func (s *Store) Session(id string) (*Session, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	session, ok := s.sessions[id]
	if !ok {
		return nil, ErrSessionNotFound
	}
	return cloneSession(session), nil
}

func (s *Store) ActiveSession() (*Session, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var active *Session
	for _, session := range s.sessions {
		if session.Active && (active == nil || session.UpdatedAt.After(active.UpdatedAt)) {
			active = session
		}
	}
	if active == nil {
		return nil, ErrSessionNotFound
	}
	return cloneSession(active), nil
}

func (s *Store) TouchDraft(sessionID, paragraphID string, draft Draft) (*Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, ok := s.sessions[sessionID]
	if !ok {
		return nil, ErrSessionNotFound
	}
	if !session.Active {
		return nil, ErrSessionClosed
	}
	if _, ok := s.doc.Paragraph(paragraphID); !ok {
		return nil, ErrParagraphUnknown
	}
	if !draft.Status.Valid() || draft.Status == StatusUnmarked {
		return nil, fmt.Errorf("%w: %q", ErrUnknownStatus, draft.Status)
	}
	draft.UpdatedAt = s.nowLocked()
	session.Drafts[paragraphID] = draft
	session.EditorParagraph = paragraphID
	session.UpdatedAt = draft.UpdatedAt
	return cloneSession(session), nil
}

func (s *Store) DiscardDraft(sessionID, paragraphID string) (*Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, ok := s.sessions[sessionID]
	if !ok {
		return nil, ErrSessionNotFound
	}
	delete(session.Drafts, paragraphID)
	session.UpdatedAt = s.nowLocked()
	if session.EditorParagraph == paragraphID {
		session.EditorParagraph = ""
	}
	return cloneSession(session), nil
}

func (s *Store) CommitSession(sessionID string) (*Session, []*Mark, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, ok := s.sessions[sessionID]
	if !ok {
		return nil, nil, ErrSessionNotFound
	}
	if !session.Active {
		return nil, nil, ErrSessionClosed
	}
	paragraphIDs := make([]string, 0, len(session.Drafts))
	for paragraphID := range session.Drafts {
		paragraphIDs = append(paragraphIDs, paragraphID)
	}
	sort.Strings(paragraphIDs)
	committed := make([]*Mark, 0, len(paragraphIDs))
	source := Source{Kind: "manual", Ref: "editor-session:" + session.ID, Label: "编辑会话提交"}
	for _, paragraphID := range paragraphIDs {
		draft := session.Drafts[paragraphID]
		mark, err := s.applyLocked(paragraphID, draft.Status, source, draft.Note)
		if err != nil {
			return nil, nil, err
		}
		committed = append(committed, mark)
		delete(session.Drafts, paragraphID)
	}
	session.UpdatedAt = s.nowLocked()
	session.EditorParagraph = ""
	return cloneSession(session), committed, nil
}

func (s *Store) CloseSession(sessionID string) (*Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, ok := s.sessions[sessionID]
	if !ok {
		return nil, ErrSessionNotFound
	}
	session.Active = false
	session.UpdatedAt = s.nowLocked()
	return cloneSession(session), nil
}

func cloneSession(session *Session) *Session {
	if session == nil {
		return nil
	}
	clone := *session
	clone.Drafts = cloneDraftMap(session.Drafts)
	return &clone
}

func (s *Store) sessionDraftLocked(sessionID, paragraphID string) (Draft, bool) {
	session, ok := s.sessions[sessionID]
	if !ok {
		return Draft{}, false
	}
	draft, ok := session.Drafts[paragraphID]
	return draft, ok
}
