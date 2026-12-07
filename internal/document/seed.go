package document

import _ "embed"
import "encoding/json"

//go:embed seed_state.json
var seedStateJSON []byte

type seedEnvelope struct {
	APIVersion string `json:"apiVersion"`
	Data       struct {
		Document Document `json:"document"`
	} `json:"data"`
}

func SeedDocument() *Document {
	var envelope seedEnvelope
	if err := json.Unmarshal(seedStateJSON, &envelope); err != nil {
		panic(err)
	}
	documentValue := envelope.Data.Document
	documentValue.Revision = 1
	for index := range documentValue.Paragraphs {
		documentValue.Paragraphs[index].Fingerprint = Fingerprint(documentValue.Paragraphs[index].Text)
	}
	documentValue.Reorder()
	return &documentValue
}

func SeedParagraphIDs() []string {
	doc := SeedDocument()
	ids := make([]string, 0, len(doc.Paragraphs))
	for _, paragraph := range doc.Paragraphs {
		ids = append(ids, paragraph.ID)
	}
	return ids
}
