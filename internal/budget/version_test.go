package budget

import "testing"

func TestVersionBoundarySamples(t *testing.T) {
	for _, tc := range BoundarySamples().VersionCases {
		t.Run(tc.Name, func(t *testing.T) {
			if tc.Required != "" {
				cmp, err := CompareVersion(tc.Client, tc.Required)
				if tc.ParseError {
					if err == nil {
						t.Fatalf("expected parse error for client=%q required=%q, got cmp=%d",
							tc.Client, tc.Required, cmp)
					}
					return
				}
				if err != nil {
					t.Fatalf("unexpected parse error: %v", err)
				}
				if tc.WantCompare != nil && cmp != *tc.WantCompare {
					t.Fatalf("compare(%q,%q)=%d, want %d", tc.Client, tc.Required, cmp, *tc.WantCompare)
				}
			} else if _, err := ParseVersion(tc.Client); tc.ParseError != (err != nil) {
				t.Fatalf("client parse error mismatch: %v", err)
			}
			ok, err := MustSatisfy(tc.Client, tc.Required)
			if err != nil {
				t.Fatalf("MustSatisfy error: %v", err)
			}
			if tc.WantSatisfy != nil && ok != *tc.WantSatisfy {
				t.Fatalf("MustSatisfy(%q,%q)=%v, want %v", tc.Client, tc.Required, ok, *tc.WantSatisfy)
			}
		})
	}
}

func TestPrereleasePrecedenceChain(t *testing.T) {
	chain := []string{
		"1.0.0-alpha",
		"1.0.0-alpha.1",
		"1.0.0-alpha.beta",
		"1.0.0-beta",
		"1.0.0-beta.2",
		"1.0.0-beta.11",
		"1.0.0-rc.1",
		"1.0.0",
	}
	for i := 1; i < len(chain); i++ {
		cmp, err := CompareVersion(chain[i], chain[i-1])
		if err != nil {
			t.Fatalf("parse %s: %v", chain[i], err)
		}
		if cmp <= 0 {
			t.Fatalf("%s must be greater than %s, got %d", chain[i], chain[i-1], cmp)
		}
	}
}

func TestStaleEpochFixturesDocumented(t *testing.T) {
	cases := BoundarySamples().StaleCases
	if len(cases) != 4 {
		t.Fatalf("want 4 stale epoch fixtures, got %d", len(cases))
	}
	for _, c := range cases {
		accepted := c.SubmitEpoch == c.CurrentEpoch
		if accepted != c.Accepted {
			t.Fatalf("fixture %q: acceptance mismatch", c.Name)
		}
	}
}
