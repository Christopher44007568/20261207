package identity

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"time"
)

// New returns a stable, URL-safe identifier with a readable prefix.
func New(prefix string) string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%s-%d", prefix, time.Now().UnixNano())
	}
	return fmt.Sprintf("%s-%d-%s", prefix, time.Now().UnixNano(), hex.EncodeToString(b))
}
