package offline

import "errors"

// ErrHistoryReadOnly is returned when something tries to mutate imported
// history. Imported/replayed old data is read-only; current operations
// continue against the live draft cache instead.
var ErrHistoryReadOnly = errors.New("imported history is read-only")

// ImportHistory appends old (replayed) records to the read-only history log.
// It never touches the live draft cache, so current operations keep working
// against their own state.
func (s *Store) ImportHistory(records []Draft) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, r := range records {
		r.Origin = "history"
		s.history = append(s.history, r)
	}
	return len(records)
}

// History returns a copy of the read-only imported history.
func (s *Store) History() []Draft {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Draft, len(s.history))
	copy(out, s.history)
	return out
}

// MutateHistory always fails: imported history is read-only.
func (s *Store) MutateHistory(_ Draft) error {
	return ErrHistoryReadOnly
}
