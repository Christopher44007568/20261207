package stage

import "errors"

// IsStageEnded reports whether an error wraps ErrStageEnded.
func IsStageEnded(err error) bool {
	return errors.Is(err, ErrStageEnded)
}

func cloneRecord(rec *Record) *Record {
	if rec == nil {
		return nil
	}
	copy := *rec
	copy.Payload = clonePayload(rec.Payload)
	return &copy
}

func clonePayload(in map[string]any) map[string]any {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

func mergePayload(base, patch map[string]any) map[string]any {
	merged := clonePayload(base)
	if merged == nil {
		merged = make(map[string]any, len(patch))
	}
	for k, v := range patch {
		merged[k] = v
	}
	if len(merged) == 0 {
		return nil
	}
	return merged
}
