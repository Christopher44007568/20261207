package engine

import "github.com/local/record-threeway-merge/internal/store"

// View renders a session to its stable wire representation. Field order is
// the session's slice order, which itself follows schema order.
func (s *Session) View() SessionView {
	fields := make([]FieldView, 0, len(s.Fields))
	conflicts := 0
	for _, f := range s.Fields {
		if f.Status == StatusConflict {
			conflicts++
		}
		fields = append(fields, FieldView{
			Name:       f.Name,
			Kind:       f.Kind,
			Status:     f.Status,
			Base:       f.Base,
			Local:      f.Local,
			Remote:     f.Remote,
			Merged:     f.Merged,
			Choice:     f.Choice,
			Selectable: f.Status == StatusConflict && f.Kind != store.KindDerived,
		})
	}
	return SessionView{
		ID:          s.ID,
		ObjectID:    s.ObjectID,
		RecordID:    s.RecordID,
		BaseVersion: s.BaseVersion,
		RemoteLabel: s.RemoteLabel,
		Status:      s.Status,
		Fields:      fields,
		CanUndo:     len(s.UndoStack) > 0,
		Conflicts:   conflicts,
	}
}
