package engine

import (
	"fmt"
	"reflect"
	"sort"

	"github.com/local/record-threeway-merge/internal/store"
)

// Engine owns durable records plus all in-memory merge sessions. A single
// mutex makes session staging and record writes atomic with respect to each
// other; sessions never leave a half-merged structure behind.
type Engine struct {
	store    *store.Store
	sessions map[string]*Session
}

func New(st *store.Store) *Engine {
	return &Engine{store: st, sessions: map[string]*Session{}}
}

func (e *Engine) newID(prefix string) string {
	return fmt.Sprintf("%s_%d", prefix, e.store.NextSeq())
}

// PutSchema validates and stores the ordered field layout for an object.
// Derived fields must declare an existing formula and an acyclic dependency
// graph so recomputation always has a topological order.
func (e *Engine) PutSchema(sc store.Schema) error {
	if sc.ObjectID == "" {
		return fmt.Errorf("%w: object_id is required", ErrValidation)
	}
	if len(sc.Fields) == 0 {
		return fmt.Errorf("%w: schema %q has no fields", ErrValidation, sc.ObjectID)
	}
	known := map[string]bool{}
	for _, f := range sc.Fields {
		if f.Name == "" {
			return fmt.Errorf("%w: field name is required", ErrValidation)
		}
		if known[f.Name] {
			return fmt.Errorf("%w: duplicate field %q", ErrValidation, f.Name)
		}
		known[f.Name] = true
	}
	for _, f := range sc.Fields {
		if f.Kind == store.KindDerived {
			if _, ok := formulas[f.Formula]; !ok {
				return fmt.Errorf("%w: field %q uses unknown formula %q", ErrValidation, f.Name, f.Formula)
			}
			if len(f.DependsOn) == 0 {
				return fmt.Errorf("%w: derived field %q must declare dependencies", ErrValidation, f.Name)
			}
			for _, dep := range f.DependsOn {
				if !known[dep] {
					return fmt.Errorf("%w: field %q depends on unknown field %q", ErrValidation, f.Name, dep)
				}
			}
		}
	}
	if err := validateDependencyOrder(sc.Fields); err != nil {
		return err
	}
	e.store.Lock()
	defer e.store.Unlock()
	e.store.Snapshot().Schemas[sc.ObjectID] = &sc
	return e.store.Persist()
}

func validateDependencyOrder(fields []store.FieldDef) error {
	index := map[string]int{}
	for i, f := range fields {
		index[f.Name] = i
	}
	visiting := map[string]bool{}
	var visit func(name string, trail []string) error
	visit = func(name string, trail []string) error {
		if visiting[name] {
			return fmt.Errorf("%w: dependency cycle %s", ErrValidation, append(trail, name))
		}
		visiting[name] = true
		defer delete(visiting, name)
		for _, f := range fields {
			if f.Name != name {
				continue
			}
			for _, dep := range f.DependsOn {
				if err := visit(dep, append(trail, name)); err != nil {
					return err
				}
			}
		}
		return nil
	}
	for _, f := range fields {
		if err := visit(f.Name, nil); err != nil {
			return err
		}
	}
	return nil
}

// GetSchema returns a deep-ish copy so callers cannot mutate stored layout.
func (e *Engine) GetSchema(objectID string) (*store.Schema, error) {
	e.store.RLock()
	defer e.store.RUnlock()
	sc, ok := e.store.Snapshot().Schemas[objectID]
	if !ok {
		return nil, fmt.Errorf("%w: schema for object %q", ErrNotFound, objectID)
	}
	cp := *sc
	cp.Fields = append([]store.FieldDef(nil), sc.Fields...)
	return &cp, nil
}

// valueEqual compares normalised JSON values.
func valueEqual(a, b any) bool {
	return reflect.DeepEqual(normalizeValue(a), normalizeValue(b))
}

// normalizeValue turns encoding/json numbers into float64 and drops nothing
// else; every stored value already passes through this on write.
func normalizeValue(v any) any {
	switch t := v.(type) {
	case nil:
		return nil
	case float64, float32, int, int64, int32, bool, string:
		return t
	case []any:
		out := make([]any, len(t))
		for i := range t {
			out[i] = normalizeValue(t[i])
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(t))
		for k, val := range t {
			out[k] = normalizeValue(val)
		}
		return out
	default:
		return v
	}
}

// orderedFieldNames returns schema fields first (declared order), then any
// values present only on the wire sorted by name. This is the single source
// of stable field ordering used by every response.
func orderedFieldNames(sc *store.Schema, maps ...map[string]any) []string {
	seen := map[string]bool{}
	var names []string
	for _, f := range sc.Fields {
		seen[f.Name] = true
		names = append(names, f.Name)
	}
	extra := map[string]bool{}
	for _, m := range maps {
		for name := range m {
			if !seen[name] {
				extra[name] = true
			}
		}
	}
	rest := make([]string, 0, len(extra))
	for name := range extra {
		rest = append(rest, name)
	}
	sort.Strings(rest)
	return append(names, rest...)
}

func fieldMap(fields []store.RecordField) map[string]any {
	m := map[string]any{}
	for _, f := range fields {
		m[f.Name] = normalizeValue(f.Value)
	}
	return m
}

func (e *Engine) mustSchemaLocked(objectID string) (*store.Schema, error) {
	sc, ok := e.store.Snapshot().Schemas[objectID]
	if !ok {
		return nil, fmt.Errorf("%w: schema for object %q", ErrNotFound, objectID)
	}
	return sc, nil
}
