package store

// FieldKind marks whether a field is user-editable or derived from other
// fields through a formula.
type FieldKind string

const (
	KindScalar  FieldKind = "scalar"
	KindDerived FieldKind = "derived"
)

// FieldDef describes one field of an object schema. Order is significant:
// every response lists fields in schema order so wire output stays stable.
type FieldDef struct {
	Name      string    `json:"name"`
	Kind      FieldKind `json:"kind"`
	Formula   string    `json:"formula,omitempty"`
	DependsOn []string  `json:"depends_on,omitempty"`
}

// Schema is the ordered field layout for one object type.
type Schema struct {
	ObjectID string     `json:"object_id"`
	Fields   []FieldDef `json:"fields"`
}

// RecordVersion is one immutable version of a record. Fields keep the
// schema's declared order and never get reordered on the wire.
type RecordVersion struct {
	Version int           `json:"version"`
	Fields  []RecordField `json:"fields"`
}

// RecordField is a single field value. JSON values are normalised to
// nil, bool, float64, string or []any / map[string]any.
type RecordField struct {
	Name  string `json:"name"`
	Value any    `json:"value"`
}

// Record is the full version history of one record, newest last.
type Record struct {
	ObjectID string          `json:"object_id"`
	RecordID string          `json:"record_id"`
	Versions []RecordVersion `json:"versions"`
}

func (r *Record) Current() RecordVersion {
	return r.Versions[len(r.Versions)-1]
}

// State is everything persisted to the JSON snapshot. Merge sessions are
// deliberately non-persisted working state held by the engine instead.
type State struct {
	Seq     int                `json:"seq"`
	Schemas map[string]*Schema `json:"schemas"`
	Records map[string]*Record `json:"records"`
}
