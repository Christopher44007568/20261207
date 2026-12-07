package marker

import (
	_ "embed"
	"encoding/json"
)

//go:embed seed_state.json
var seedStateJSON []byte

type seedStateFile struct {
	Data struct {
		Revision int     `json:"revision"`
		Marks    []*Mark `json:"marks"`
	} `json:"data"`
}

func SeedDemoMarks() []*Mark {
	var seed seedStateFile
	if err := json.Unmarshal(seedStateJSON, &seed); err != nil {
		panic(err)
	}
	result := make([]*Mark, 0, len(seed.Data.Marks))
	for _, mark := range seed.Data.Marks {
		clone := cloneMark(mark)
		result = append(result, &clone)
	}
	return result
}

func LoadSeed(store *Store) {
	store.mu.Lock()
	defer store.mu.Unlock()
	for _, mark := range SeedDemoMarks() {
		clone := cloneMark(mark)
		if paragraph, ok := store.doc.Paragraph(clone.ParagraphID); ok {
			clone.Fingerprint = paragraph.Fingerprint
		}
		store.marks[clone.ParagraphID] = &clone
	}
	store.revision = 10
}
