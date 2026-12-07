package engine

import (
	"fmt"

	"github.com/local/record-threeway-merge/internal/store"
)

// GetSession returns a session after verifying it belongs to the supplied
// object, so a cross-object switch can never read another object's staging.
func (e *Engine) GetSession(objectID, sessionID string) (*Session, error) {
	e.store.RLock()
	defer e.store.RUnlock()
	s, ok := e.sessions[sessionID]
	if !ok {
		return nil, fmt.Errorf("%w: merge session %q", ErrNotFound, sessionID)
	}
	if s.ObjectID != objectID {
		return nil, fmt.Errorf("%w: session %q belongs to object %q, not %q",
			ErrConflict, sessionID, s.ObjectID, objectID)
	}
	return s, nil
}

// ListSessions lists sessions for one object only.
func (e *Engine) ListSessions(objectID string) []*Session {
	e.store.RLock()
	defer e.store.RUnlock()
	var out []*Session
	for _, s := range e.sessions {
		if s.ObjectID == objectID {
			out = append(out, s)
		}
	}
	return out
}

// ChooseField applies one field-level decision. Only genuine conflicts are
// user-selectable; every other field already has a deterministic outcome.
// A snapshot is pushed first so undo restores both three-way originals and
// the full prior selection set, and derived fields are recomputed
// immediately to keep dependency chains consistent.
func (e *Engine) ChooseField(objectID, sessionID string, in FieldChoiceInput) (*Session, error) {
	if in.Side != SideLocal && in.Side != SideRemote {
		return nil, fmt.Errorf("%w: side must be %q or %q", ErrValidation, SideLocal, SideRemote)
	}
	e.store.Lock()
	defer e.store.Unlock()
	s, err := e.lockedSession(objectID, sessionID)
	if err != nil {
		return nil, err
	}
	if err := s.ensureWritable(); err != nil {
		return nil, err
	}
	field := s.field(in.FieldName)
	if field == nil {
		return nil, fmt.Errorf("%w: field %q not in merge %q", ErrNotFound, in.FieldName, sessionID)
	}
	if field.Kind == store.KindDerived {
		return nil, fmt.Errorf("%w: derived field %q follows its dependencies", ErrFieldNotWritable, field.Name)
	}
	if field.Status != StatusConflict {
		return nil, fmt.Errorf("%w: field %q has status %q and needs no selection",
			ErrFieldNotWritable, field.Name, field.Status)
	}

	s.pushUndo()
	field.Choice = in.Side
	field.Status = StatusResolved
	if in.Side == SideLocal {
		field.Merged = field.Local
	} else {
		field.Merged = field.Remote
	}
	e.recomputeSessionDerived(s)
	s.refreshStatus()
	return s, nil
}

// Undo pops the latest field-choice snapshot, restoring the original base /
// local / remote values and every prior selection. It never mutates the
// stored record; only session staging changes.
func (e *Engine) Undo(objectID, sessionID string) (*Session, error) {
	e.store.Lock()
	defer e.store.Unlock()
	s, err := e.lockedSession(objectID, sessionID)
	if err != nil {
		return nil, err
	}
	if err := s.ensureWritable(); err != nil {
		return nil, err
	}
	if len(s.UndoStack) == 0 {
		return nil, fmt.Errorf("%w: nothing to undo in session %q", ErrValidation, sessionID)
	}
	snap := s.UndoStack[len(s.UndoStack)-1]
	s.UndoStack = s.UndoStack[:len(s.UndoStack)-1]
	s.Fields = make([]*fieldState, len(snap.Fields))
	for i, f := range snap.Fields {
		cp := f
		s.Fields[i] = &cp
	}
	if s.Status == SessionStale {
		return s, nil
	}
	s.refreshStatus()
	return s, nil
}

// Cancel abandons a merge without touching the stored record.
func (e *Engine) Cancel(objectID, sessionID string) (*Session, error) {
	e.store.Lock()
	defer e.store.Unlock()
	s, err := e.lockedSession(objectID, sessionID)
	if err != nil {
		return nil, err
	}
	if s.Status == SessionCommitted {
		return nil, fmt.Errorf("%w: session %q already committed", ErrSessionClosed, sessionID)
	}
	s.Status = SessionCanceled
	return s, nil
}

// Commit writes the merge result atomically. Any unresolved conflict, a
// stale base version, or a persistence failure refuses the whole operation:
// the stored record is never left at a partial merge.
func (e *Engine) Commit(objectID, sessionID string) (*Session, error) {
	e.store.Lock()
	defer e.store.Unlock()
	s, err := e.lockedSession(objectID, sessionID)
	if err != nil {
		return nil, err
	}
	if s.Status == SessionCommitted {
		return nil, fmt.Errorf("%w: session %q already committed", ErrSessionClosed, sessionID)
	}
	if s.Status == SessionCanceled || s.Status == SessionSuperseded {
		return nil, fmt.Errorf("%w: session %q is %s", ErrSessionClosed, sessionID, s.Status)
	}
	if n := s.Conflicts(); n > 0 {
		s.FailureReason = fmt.Sprintf("%d field(s) still conflict", n)
		return nil, fmt.Errorf("%w: %s", ErrUnresolved, s.FailureReason)
	}

	rec, ok := e.store.Snapshot().Records[recordKey(s.ObjectID, s.RecordID)]
	if !ok {
		return nil, fmt.Errorf("%w: record %q of object %q", ErrNotFound, s.RecordID, s.ObjectID)
	}
	current := rec.Current().Version
	if current != s.BaseVersion {
		s.Status = SessionStale
		s.FailureReason = fmt.Sprintf("base version %d is stale; record is now at %d", s.BaseVersion, current)
		return nil, fmt.Errorf("%w: %s", ErrSessionStale, s.FailureReason)
	}
	sc, err := e.mustSchemaLocked(s.ObjectID)
	if err != nil {
		return nil, err
	}

	values := map[string]any{}
	for _, f := range s.Fields {
		values[f.Name] = f.Merged
	}
	if _, err := recomputeDerived(sc, values); err != nil {
		return nil, err
	}
	rv := store.RecordVersion{Version: current + 1, Fields: toOrderedFields(sc, values)}
	rec.Versions = append(rec.Versions, rv)
	if err := e.store.Persist(); err != nil {
		rec.Versions = rec.Versions[:len(rec.Versions)-1]
		s.FailureReason = "persistence failed; merge was not written"
		return nil, fmt.Errorf("commit merge: %w", err)
	}
	s.Status = SessionCommitted
	return s, nil
}

func (e *Engine) lockedSession(objectID, sessionID string) (*Session, error) {
	s, ok := e.sessions[sessionID]
	if !ok {
		return nil, fmt.Errorf("%w: merge session %q", ErrNotFound, sessionID)
	}
	if s.ObjectID != objectID {
		return nil, fmt.Errorf("%w: session %q belongs to object %q, not %q",
			ErrConflict, sessionID, s.ObjectID, objectID)
	}
	return s, nil
}

func (s *Session) ensureWritable() error {
	switch s.Status {
	case SessionOpen, SessionResolved, SessionStale:
		return nil
	default:
		return fmt.Errorf("%w: session %q is %s", ErrSessionClosed, s.ID, s.Status)
	}
}

func (s *Session) field(name string) *fieldState {
	for _, f := range s.Fields {
		if f.Name == name {
			return f
		}
	}
	return nil
}

func (s *Session) pushUndo() {
	fields := make([]fieldState, len(s.Fields))
	for i, f := range s.Fields {
		fields[i] = *f
	}
	s.UndoStack = append(s.UndoStack, snapshot{Fields: fields})
}

func (s *Session) refreshStatus() {
	if s.Conflicts() > 0 {
		s.Status = SessionOpen
		return
	}
	if s.Status != SessionStale {
		s.Status = SessionResolved
	}
}

// recomputeSessionDerived reruns formulas using the merged scalar values so
// choosing one side on a dependency immediately refreshes its dependents.
func (e *Engine) recomputeSessionDerived(s *Session) {
	sc, err := e.mustSchemaLocked(s.ObjectID)
	if err != nil {
		return
	}
	values := map[string]any{}
	for _, f := range s.Fields {
		values[f.Name] = f.Merged
	}
	if _, err := recomputeDerived(sc, values); err != nil {
		return
	}
	for _, f := range s.Fields {
		if f.Kind == store.KindDerived {
			f.Merged = values[f.Name]
		}
	}
}
