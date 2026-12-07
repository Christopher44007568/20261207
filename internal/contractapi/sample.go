package contractapi

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"sort"
	"strings"
	"time"
)

const catalogSelectionContract = "catalog:selection"

func CanonicalItemLine(item Item) string {
	selectable := "1"
	if !item.Selectable {
		selectable = "0"
	}
	quantity := item.Quantity
	if quantity <= 0 {
		quantity = 1
	}
	return fmt.Sprintf("%s|%s|%s|%d|%s", item.ID, item.Label, item.Category, quantity, selectable)
}

func CanonicalChecksum(items []Item) string {
	lines := make([]string, 0, len(items))
	for _, item := range items {
		lines = append(lines, CanonicalItemLine(item))
	}
	sort.Strings(lines)
	hash := sha256.New()
	_, _ = io.WriteString(hash, strings.Join(lines, "\n"))
	return hex.EncodeToString(hash.Sum(nil))
}

func standardItems() []Item {
	return []Item{
		{ID: "CAT-1001", Label: "城市导览套件", Category: "exhibit", Quantity: 1, Selectable: true},
		{ID: "CAT-1002", Label: "AR 讲解卡", Category: "media", Quantity: 4, Selectable: false},
		{ID: "CAT-1003", Label: "语音导览器", Category: "device", Quantity: 2, Selectable: true},
	}
}

func standardDependencies(componentID string) []Dependency {
	return []Dependency{
		{
			ID:       "catalog-sample-api",
			Kind:     "http",
			Endpoint: SampleEndpoint,
			Status:   "available",
			Expected: "available",
			Owner:    componentID,
		},
		{
			ID:        "selection-contract-v2",
			Kind:      "event-contract",
			EventType: catalogSelectionContract,
			Version:   2,
			Status:    "registered",
			Expected:  "registered",
			Owner:     "contract-registry",
		},
	}
}

func BuildSample(componentID string, version int, scenario string, now time.Time) SampleResponse {
	if strings.TrimSpace(componentID) == "" {
		componentID = "catalog-picker"
	}
	if version <= 0 {
		version = 2
	}

	sample := SampleResponse{
		ComponentID:       componentID,
		ContractType:      catalogSelectionContract,
		Version:           version,
		SelectionID:       "selfloop-sel-001",
		CatalogID:         "catalog-2026",
		DataStatus:        "sample",
		Placeholder:       false,
		ChecksumAlgorithm: ChecksumAlgorithm,
		GeneratedAt:       now.UTC(),
		Items:             standardItems(),
		Dependencies:      standardDependencies(componentID),
	}

	switch scenario {
	case "placeholder":
		sample.DataStatus = "placeholder"
		sample.Placeholder = true
		sample.Provenance = "placeholder"
		sample.SelectionID = "placeholder-selection"
		sample.Items = []Item{{
			ID:         "PLACEHOLDER-CAT-1",
			Label:      "占位样例，不可作为最终答案",
			Category:   "placeholder",
			Quantity:   1,
			Selectable: true,
		}}
		sample.Dependencies = standardDependencies(componentID)
	case "missing-dependency":
		sample.Dependencies = append(sample.Dependencies, Dependency{
			ID:       "catalog-search-index",
			Kind:     "http",
			Endpoint: "/api/catalog/search",
			Status:   "missing",
			Expected: "available",
			Owner:    componentID,
			Message:  "搜索索引依赖尚未接入 Go 模拟器",
		})
	case "invalid-payload":
		sample.Items = []Item{{
			ID:         "CAT-BAD-1",
			Label:      "",
			Category:   "media",
			Quantity:   1,
			Selectable: true,
		}}
		sample.DataStatus = "invalid-sample"
	default:
		scenario = "standard"
	}

	sample.ItemCount = len(sample.Items)
	sample.Checksum = CanonicalChecksum(sample.Items)
	return sample
}
