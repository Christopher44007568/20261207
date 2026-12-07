package engine

import (
	"fmt"
	"strings"

	"github.com/local/record-threeway-merge/internal/store"
)

// formulas are deterministic derived-field computations over already
// normalised JSON values. Missing or non-numeric inputs evaluate to 0 for
// numeric formulas so recomputation never panics.
var formulas = map[string]func(deps map[string]any, def store.FieldDef) (any, error){
	"sum":     formulaSum,
	"product": formulaProduct,
	"concat":  formulaConcat,
	"copy":    formulaCopy,
}

func toFloat(v any) float64 {
	switch n := v.(type) {
	case float64:
		return n
	case float32:
		return float64(n)
	case int:
		return float64(n)
	case int64:
		return float64(n)
	case int32:
		return float64(n)
	default:
		return 0
	}
}

func formulaSum(deps map[string]any, _ store.FieldDef) (any, error) {
	var total float64
	for _, v := range deps {
		total += toFloat(v)
	}
	return total, nil
}

func formulaProduct(deps map[string]any, def store.FieldDef) (any, error) {
	result := 1.0
	for _, name := range def.DependsOn {
		result *= toFloat(deps[name])
	}
	return result, nil
}

func formulaConcat(deps map[string]any, def store.FieldDef) (any, error) {
	var b strings.Builder
	for _, name := range def.DependsOn {
		b.WriteString(fmt.Sprintf("%v", deps[name]))
	}
	return b.String(), nil
}

func formulaCopy(deps map[string]any, def store.FieldDef) (any, error) {
	if len(def.DependsOn) != 1 {
		return nil, fmt.Errorf("%w: copy formula needs exactly one dependency", ErrValidation)
	}
	return deps[def.DependsOn[0]], nil
}

// topoOrder returns field names so every dependency is computed first.
func topoOrder(fields []store.FieldDef) ([]string, error) {
	deps := map[string][]string{}
	known := map[string]bool{}
	for _, f := range fields {
		known[f.Name] = true
		deps[f.Name] = append([]string(nil), f.DependsOn...)
	}
	var order []string
	emitted := map[string]bool{}
	for len(order) < len(fields) {
		progress := false
		for _, f := range fields {
			if emitted[f.Name] {
				continue
			}
			ready := true
			for _, dep := range deps[f.Name] {
				if !known[dep] || !emitted[dep] {
					ready = false
					break
				}
			}
			if ready {
				order = append(order, f.Name)
				emitted[f.Name] = true
				progress = true
			}
		}
		if !progress {
			return nil, fmt.Errorf("%w: dependency cycle among derived fields", ErrValidation)
		}
	}
	return order, nil
}

// recomputeDerived recalculates every derived field from the scalar values
// currently held in values, following dependency order. Scalar entries are
// untouched, so the output keeps the schema's field order.
func recomputeDerived(sc *store.Schema, values map[string]any) (map[string]any, error) {
	order, err := topoOrder(sc.Fields)
	if err != nil {
		return nil, err
	}
	defs := map[string]store.FieldDef{}
	for _, f := range sc.Fields {
		defs[f.Name] = f
	}
	for _, name := range order {
		def := defs[name]
		if def.Kind != store.KindDerived {
			continue
		}
		deps := map[string]any{}
		for _, dep := range def.DependsOn {
			deps[dep] = values[dep]
		}
		fn := formulas[def.Formula]
		out, err := fn(deps, def)
		if err != nil {
			return nil, err
		}
		values[name] = normalizeValue(out)
	}
	return values, nil
}
