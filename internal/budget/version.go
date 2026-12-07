// Package budget holds the core domain logic for the intersection-observer
// reading budgeter: version comparison, boundary samples and budget math.
package budget

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// Version is a semantic version: MAJOR.MINOR.PATCH with an optional
// dot-separated prerelease. Build metadata is accepted but never participates
// in precedence comparison.
type Version struct {
	Major int
	Minor int
	Patch int
	Pre   []string
	Raw   string
}

var (
	ErrEmptyVersion   = errors.New("budget: empty version")
	ErrInvalidVersion = errors.New("budget: invalid version")
)

// ParseVersion parses strings like "1.2.3", "v1.2.3-alpha.1" or "1.2.3+build.7".
func ParseVersion(s string) (Version, error) {
	raw := strings.TrimSpace(s)
	if raw == "" {
		return Version{}, ErrEmptyVersion
	}
	v := Version{Raw: raw}

	if strings.HasPrefix(raw, "v") || strings.HasPrefix(raw, "V") {
		raw = raw[1:]
	}
	// Build metadata is ignored for precedence.
	if i := strings.IndexByte(raw, '+'); i >= 0 {
		build := raw[i+1:]
		if build == "" || strings.Contains(build, "..") ||
			strings.HasPrefix(build, ".") || strings.HasSuffix(build, ".") {
			return Version{}, fmt.Errorf("%w: bad build metadata in %q", ErrInvalidVersion, s)
		}
		raw = raw[:i]
	}

	core := raw
	if i := strings.IndexByte(raw, '-'); i >= 0 {
		core = raw[:i]
		pre := raw[i+1:]
		if pre == "" || strings.Contains(pre, "..") ||
			strings.HasPrefix(pre, ".") || strings.HasSuffix(pre, ".") {
			return Version{}, fmt.Errorf("%w: bad prerelease in %q", ErrInvalidVersion, s)
		}
		v.Pre = strings.Split(pre, ".")
		for _, id := range v.Pre {
			if id == "" {
				return Version{}, fmt.Errorf("%w: empty prerelease identifier in %q", ErrInvalidVersion, s)
			}
			if isDigits(id) && len(id) > 1 && id[0] == '0' {
				return Version{}, fmt.Errorf("%w: leading zero in numeric identifier %q", ErrInvalidVersion, id)
			}
		}
	}

	parts := strings.Split(core, ".")
	if len(parts) != 3 {
		return Version{}, fmt.Errorf("%w: %q must have MAJOR.MINOR.PATCH", ErrInvalidVersion, s)
	}
	nums := [...]*int{&v.Major, &v.Minor, &v.Patch}
	for i, p := range parts {
		n, err := parseNumericID(p)
		if err != nil {
			return Version{}, fmt.Errorf("%w: %q: %v", ErrInvalidVersion, s, err)
		}
		*nums[i] = n
	}
	return v, nil
}

func parseNumericID(id string) (int, error) {
	if id == "" || !isDigits(id) {
		return 0, errors.New("version core component must be non-negative digits")
	}
	if len(id) > 1 && id[0] == '0' {
		return 0, errors.New("version core component must not have leading zeros")
	}
	return strconv.Atoi(id)
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// Compare returns -1 when v < o, 0 when equal and 1 when v > o.
func (v Version) Compare(o Version) int {
	switch {
	case v.Major != o.Major:
		return sign(v.Major - o.Major)
	case v.Minor != o.Minor:
		return sign(v.Minor - o.Minor)
	case v.Patch != o.Patch:
		return sign(v.Patch - o.Patch)
	}
	return comparePrerelease(v.Pre, o.Pre)
}

// CompareVersion parses both strings and compares them.
func CompareVersion(a, b string) (int, error) {
	va, err := ParseVersion(a)
	if err != nil {
		return 0, err
	}
	vb, err := ParseVersion(b)
	if err != nil {
		return 0, err
	}
	return va.Compare(vb), nil
}

// MustSatisfy reports whether client meets the server requirement.
// A missing or unparseable requirement means any parseable client is accepted.
func MustSatisfy(client, required string) (bool, error) {
	c, err := ParseVersion(client)
	if err != nil {
		return false, err
	}
	if strings.TrimSpace(required) == "" {
		return true, nil
	}
	r, err := ParseVersion(required)
	if err != nil {
		return false, err
	}
	return c.Compare(r) >= 0, nil
}

func comparePrerelease(a, b []string) int {
	// No prerelease has higher precedence than any prerelease.
	if len(a) == 0 && len(b) == 0 {
		return 0
	}
	if len(a) == 0 {
		return 1
	}
	if len(b) == 0 {
		return -1
	}
	for i := 0; i < len(a) && i < len(b); i++ {
		if c := compareIdentifier(a[i], b[i]); c != 0 {
			return c
		}
	}
	return sign(len(a) - len(b))
}

func compareIdentifier(a, b string) int {
	an, bn := isDigits(a), isDigits(b)
	switch {
	case an && bn:
		x, _ := strconv.Atoi(a)
		y, _ := strconv.Atoi(b)
		return sign(x - y)
	case an && !bn:
		return -1 // numeric identifiers have lower precedence
	case !an && bn:
		return 1
	case a == b:
		return 0
	case a < b:
		return -1
	default:
		return 1
	}
}

func sign(n int) int {
	switch {
	case n < 0:
		return -1
	case n > 0:
		return 1
	default:
		return 0
	}
}
