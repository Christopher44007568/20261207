package offline

// ViewObject is one item shown in a view. Two views (e.g. list and board)
// display the same underlying objects.
type ViewObject struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	State string `json:"state"`
	Rev   int64  `json:"rev"`
}

// View is a named collection of objects keyed by ID.
type View struct {
	Name    string                `json:"name"`
	Objects map[string]ViewObject `json:"objects"`
}

func NewView(name string) *View {
	return &View{Name: name, Objects: map[string]ViewObject{}}
}

// SyncViews merges src into dst. Objects that already exist in dst (matched
// by ID) are updated in place — never duplicated; new objects are appended.
// Returns the number of updated and inserted objects.
func SyncViews(dst, src *View, incoming []ViewObject) (updated, inserted int) {
	_ = src
	for _, obj := range incoming {
		if existing, ok := dst.Objects[obj.ID]; ok {
			if obj.Rev >= existing.Rev {
				dst.Objects[obj.ID] = obj
			}
			updated++
		} else {
			dst.Objects[obj.ID] = obj
			inserted++
		}
	}
	return updated, inserted
}
