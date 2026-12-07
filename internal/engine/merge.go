package engine

import (
	"fmt"

	"github.com/local/record-threeway-merge/internal/store"
)

// StartMerge opens a three-way merge session bound to the current stored
// version of the target record. Local and remote tab edits are compared
// against that common base; sessions for other objects are never touched.
func (e *Engine) StartMerge(in StartMergeInput) (*Session, error) {
	if in.ObjectID == "" || in.RecordID == "" {
		return nil, fmt.Errorf("%w: object_id and record_id are required", ErrValidation)
	}
	if in.RemoteLabel == "" {
		in.RemoteLabel = "remote-tab"
	}
	e.store.Lock()
	defer e.store.Unlock()
	sc, err := e.mustSchemaLocked(in.ObjectID)
	if err != nil {
		return nil, err
	}
	key := recordKey(in.ObjectID, in.RecordID)
	rec, ok := e.store.Snapshot().Records[key]
	if !ok {
		return nil, fmt.Errorf("%w: record %q of object %q", ErrNotFound, in.RecordID, in.ObjectID)
	}
	baseVersion := rec.Current().Version
	if s := e.activeSessionLocked(key); s != nil {
		return nil, fmt.Errorf("%w: open merge session %q already targets %s/%s; cancel or finish it first",
			ErrConflict, s.ID, in.ObjectID, in.RecordID)
	}

	local, err := sideValues(sc, in.Local)
	if err != nil {
		return nil, err
	}
	remote, err := sideValues(sc, in.Remote)
	if err != nil {
		return nil, err
	}
	base := mapFromRecord(rec.Current())

	session := &Session{
		ID:          e.newID("merge"),
		ObjectID:    in.ObjectID,
		RecordID:    in.RecordID,
		BaseVersion: baseVersion,
		RemoteLabel: in.RemoteLabel,
		Status:      SessionOpen,
	}
	session.Fields = buildFieldStates(sc, base, local, remote)
	if session.Conflicts() == 0 {
		session.Status = SessionResolved
	}
	e.sessions[session.ID] = session
	return session, nil
}

// RetryMerge binds a fresh task to the current record version. The old
// session is superseded (its three-way values and choices no longer apply)
// and a brand-new session with an empty undo stack is returned.
func (e *Engine) RetryMerge(sessionID string, in RetryMergeInput) (*Session, error) {
	e.store.Lock()
	defer e.store.Unlock()
	old, ok := e.sessions[sessionID]
	if !ok {
		return nil, fmt.Errorf("%w: merge session %q", ErrNotFound, sessionID)
	}
	if old.Status == SessionCommitted {
		return nil, fmt.Errorf("%w: session %q already committed", ErrSessionClosed, sessionID)
	}
	rec, ok := e.store.Snapshot().Records[recordKey(old.ObjectID, old.RecordID)]
	if !ok {
		return nil, fmt.Errorf("%w: record %q of object %q", ErrNotFound, old.RecordID, old.ObjectID)
	}
	sc, err := e.mustSchemaLocked(old.ObjectID)
	if err != nil {
		return nil, err
	}
	local, err := sideValues(sc, in.Local)
	if err != nil {
		return nil, err
	}
	remote, err := sideValues(sc, in.Remote)
	if err != nil {
		return nil, err
	}
	base := mapFromRecord(rec.Current())

	old.Status = SessionSuperseded
	label := in.RemoteLabel
	if label == "" {
		label = old.RemoteLabel
	}
	fresh := &Session{
		ID:          e.newID("merge"),
		ObjectID:    old.ObjectID,
		RecordID:    old.RecordID,
		BaseVersion: rec.Current().Version,
		RemoteLabel: label,
		Status:      SessionOpen,
	}
	fresh.Fields = buildFieldStates(sc, base, local, remote)
	if fresh.Conflicts() == 0 {
		fresh.Status = SessionResolved
	}
	e.sessions[fresh.ID] = fresh
	return fresh, nil
}

func (e *Engine) activeSessionLocked(key string) *Session {
	for _, s := range e.sessions {
		if recordKey(s.ObjectID, s.RecordID) == key &&
			(s.Status == SessionOpen || s.Status == SessionResolved || s.Status == SessionStale) {
			return s
		}
	}
	return nil
}

// sideValues validates one tab's payload and recomputes its derived fields
// from the submitted scalar values. Derived inputs are rejected so server
// recomputation stays the single source of truth.
func sideValues(sc *store.Schema, fields []store.RecordField) (map[string]any, error) {
	incoming := map[string]any{}
	for _, f := range fields {
		incoming[f.Name] = normalizeValue(f.Value)
	}
	values := map[string]any{}
	for _, def := range sc.Fields {
		if def.Kind == store.KindDerived {
			if _, provided := incoming[def.Name]; provided {
				return nil, fmt.Errorf("%w: derived field %q is computed, not writable",
					ErrFieldNotWritable, def.Name)
			}
			continue
		}
		values[def.Name] = incoming[def.Name]
		delete(incoming, def.Name)
	}
	for name := range incoming {
		return nil, fmt.Errorf("%w: unknown field %q", ErrValidation, name)
	}
	return recomputeDerived(sc, values)
}

func mapFromRecord(rv store.RecordVersion) map[string]any {
	m := map[string]any{}
	for _, f := range rv.Fields {
		m[f.Name] = normalizeValue(f.Value)
	}
	return m
}

// buildFieldStates performs the actual three-way classification. Equal edits
// on both tabs collapse into one identical_change; diverging edits become a
// conflict. Derived fields always carry recomputed values.
func buildFieldStates(sc *store.Schema, base, local, remote map[string]any) []*fieldState {
	names := orderedFieldNames(sc, base, local, remote)
	defs := map[string]store.FieldDef{}
	for _, f := range sc.Fields {
		defs[f.Name] = f
	}
	out := make([]*fieldState, 0, len(names))
	for _, name := range names {
		def, known := defs[name]
		fs := &fieldState{
			Name:   name,
			Base:   base[name],
			Local:  local[name],
			Remote: remote[name],
		}
		if known {
			fs.Kind = def.Kind
		} else {
			fs.Kind = store.KindScalar
		}
		localChanged := !valueEqual(fs.Local, fs.Base)
		remoteChanged := !valueEqual(fs.Remote, fs.Base)
		if fs.Kind == store.KindDerived {
			fs.Status = StatusDerived
			fs.Merged = local[name]
			out = append(out, fs)
			continue
		}
		switch {
		case !localChanged && !remoteChanged:
			fs.Status = StatusUnchanged
			fs.Merged = fs.Base
		case localChanged && !remoteChanged:
			fs.Status = StatusLocalOnly
			fs.Merged = fs.Local
		case !localChanged && remoteChanged:
			fs.Status = StatusRemoteOnly
			fs.Merged = fs.Remote
		case valueEqual(fs.Local, fs.Remote):
			fs.Status = StatusIdentical
			fs.Merged = fs.Local
		default:
			fs.Status = StatusConflict
			fs.Merged = fs.Base
		}
		out = append(out, fs)
	}
	return out
}

// Conflicts counts fields still awaiting a user decision.
func (s *Session) Conflicts() int {
	n := 0
	for _, f := range s.Fields {
		if f.Status == StatusConflict {
			n++
		}
	}
	return n
}
