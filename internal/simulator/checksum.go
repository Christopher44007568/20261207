package simulator

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
)

// checksumView is the checksummed payload. The checksum field itself is
// excluded so checksums are stable across regeneration and local retries.
type checksumView struct {
	ID          string `json:"id"`
	Seed        int64  `json:"seed"`
	Description string `json:"description"`
	Initial     struct {
		FocusID string   `json:"focusId"`
		Regions []Region `json:"regions"`
	} `json:"initial"`
	Steps []Step `json:"steps"`
}

// Checksum returns a stable SHA-256 digest of the replayable scenario content.
func Checksum(sc Scenario) string {
	view := checksumView{
		ID:          sc.ID,
		Seed:        sc.Seed,
		Description: sc.Description,
		Initial:     sc.Initial,
		Steps:       sc.Steps,
	}
	data, err := json.MarshalIndent(view, "", "  ")
	if err != nil {
		panic(err)
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
