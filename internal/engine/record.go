package engine

import (
	"fmt"

	"github.com/local/record-threeway-merge/internal/store"
)

// SaveRecord applies an optimistic-concurrency write. expected_version must
// match the current stored version (0 means "record must not exist yet"),
// otherwise the write is refused with ErrVersionMismatch and nothing is
// persisted. Derived fields are always recomputed server-side.
func (e *Engine) SaveRecord(in SaveRecordInput) (*store.Record, error) {
	if in.ObjectID == "" || in.RecordID == "" {
		return nil, fmt.Errorf("%w: object_id and record_id are required", ErrValidation)
	}
	e.store.Lock()
	defer e.store.Unlock()
	sc, err := e.mustSchemaLocked(in.ObjectID)
	if err != nil {
		return nil, err
	}
	key := recordKey(in.ObjectID, in.RecordID)
	existing, exists := e.store.Snapshot().Records[key]
	currentVersion := 0
	if exists {
		currentVersion = existing.Current().Version
	}
	if in.ExpectedVersion != currentVersion {
		return nil, fmt.Errorf("%w: record %q is at version %d, client expected %d",
			ErrVersionMismatch, in.RecordID, currentVersion, in.ExpectedVersion)
	}

	incoming := map[string]any{}
	for _, f := range in.Fields {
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
		v, ok := incoming[def.Name]
		if !ok {
			if exists {
				v = valueOf(existing.Current().Fields, def.Name)
			} else {
				v = nil
			}
		}
		values[def.Name] = v
		delete(incoming, def.Name)
	}
	for name := range incoming {
		return nil, fmt.Errorf("%w: unknown field %q for object %q", ErrValidation, name, in.ObjectID)
	}
	values, err = recomputeDerived(sc, values)
	if err != nil {
		return nil, err
	}

	rv := store.RecordVersion{Version: currentVersion + 1, Fields: toOrderedFields(sc, values)}
	if !exists {
		existing = &store.Record{ObjectID: in.ObjectID, RecordID: in.RecordID}
		e.store.Snapshot().Records[key] = existing
	}
	existing.Versions = append(existing.Versions, rv)
	if err := e.store.Persist(); err != nil {
		return nil, err
	}
	return existing, nil
}

// GetRecord returns the stored record including its full version history.
func (e *Engine) GetRecord(objectID, recordID string) (*store.Record, error) {
	e.store.RLock()
	defer e.store.RUnlock()
	rec, ok := e.store.Snapshot().Records[recordKey(objectID, recordID)]
	if !ok {
		return nil, fmt.Errorf("%w: record %q of object %q", ErrNotFound, recordID, objectID)
	}
	return rec, nil
}

func recordKey(objectID, recordID string) string {
	return objectID + "/" + recordID
}

func valueOf(fields []store.RecordField, name string) any {
	for _, f := range fields {
		if f.Name == name {
			return f.Value
		}
	}
	return nil
}

// toOrderedFields emits values in schema order; any extra values are appended
// sorted by name so wire ordering stays deterministic.
func toOrderedFields(sc *store.Schema, values map[string]any) []store.RecordField {
	names := orderedFieldNames(sc, values)
	out := make([]store.RecordField, 0, len(names))
	for _, name := range names {
		out = append(out, store.RecordField{Name: name, Value: values[name]})
	}
	return out
}
