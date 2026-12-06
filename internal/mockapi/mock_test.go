package mockapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
)

func TestSamplesAreFixedAndVersionDifferentiated(t *testing.T) {
	cases := []struct {
		channel string
		phase   string
		version string
		source  string
	}{
		{"stable", "portrait", "1.4.0", "fixture://stable/portrait/v1.4.0"},
		{"stable", "landscape", "1.4.0", "fixture://stable/landscape/v1.4.0"},
		{"beta", "portrait", "2.0.0", "fixture://beta/portrait/v2.0.0"},
		{"beta", "landscape", "2.0.0", "fixture://beta/landscape/v2.0.0"},
	}
	for _, tc := range cases {
		p, err := Sample(tc.channel, tc.phase)
		if err != nil {
			t.Fatalf("Sample(%q,%q): %v", tc.channel, tc.phase, err)
		}
		if p.Version != tc.version {
			t.Errorf("%s/%s version = %q, want %q", tc.channel, tc.phase, p.Version, tc.version)
		}
		if p.DataSource != tc.source {
			t.Errorf("%s/%s dataSource = %q, want %q", tc.channel, tc.phase, p.DataSource, tc.source)
		}
		if len(p.Steps) != 4 {
			t.Errorf("%s/%s steps = %d, want 4", tc.channel, tc.phase, len(p.Steps))
		}
		// Fixed samples: a second read must be identical.
		again, err := Sample(tc.channel, tc.phase)
		if err != nil || !reflect.DeepEqual(again, p) {
			t.Fatalf("sample not deterministic for %s/%s", tc.channel, tc.phase)
		}
	}

	stable, _ := Sample("stable", "landscape")
	beta, _ := Sample("beta", "landscape")
	if stable.Version == beta.Version || stable.Schema == beta.Schema {
		t.Fatal("stable and beta samples must be differentiated by version/schema")
	}
}

func TestSampleRejectsBadInput(t *testing.T) {
	if _, err := Sample("stable", "sideways"); err == nil {
		t.Fatal("expected error for unknown phase")
	}
	if _, err := Sample("canary", "portrait"); err == nil {
		t.Fatal("expected error for unknown channel")
	}
}

func TestSampleHandlerReportsSourceAndVersionHeaders(t *testing.T) {
	srv := httptest.NewServer(Handler())
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/api/sample?channel=beta&phase=landscape")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if got := resp.Header.Get("X-Version"); got != "2.0.0" {
		t.Errorf("X-Version = %q, want 2.0.0", got)
	}
	if got := resp.Header.Get("X-Data-Source"); got != "fixture://beta/landscape/v2.0.0" {
		t.Errorf("X-Data-Source = %q", got)
	}
	var p Payload
	if err := json.NewDecoder(resp.Body).Decode(&p); err != nil {
		t.Fatal(err)
	}
	if p.Phase != "landscape" || p.Channel != "beta" {
		t.Fatalf("unexpected payload channel=%s phase=%s", p.Channel, p.Phase)
	}
}

func TestSampleHandlerBadRequestCarriesFailingStep(t *testing.T) {
	srv := httptest.NewServer(Handler())
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/api/sample?channel=stable&phase=upside-down")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", resp.StatusCode)
	}
	var body map[string]string
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["atStep"] != "request-validation" {
		t.Fatalf("atStep = %q, want request-validation", body["atStep"])
	}
}

func TestVersionEventHandler(t *testing.T) {
	srv := httptest.NewServer(Handler())
	defer srv.Close()

	resp, err := http.Post(srv.URL+"/api/version-event?channel=stable&phase=portrait", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}
	var evt NewVersionEvent
	if err := json.NewDecoder(resp.Body).Decode(&evt); err != nil {
		t.Fatal(err)
	}
	if evt.Type != "new-version" || evt.Version != "1.4.0" {
		t.Fatalf("unexpected event %+v", evt)
	}
	if resp.Header.Get("X-Data-Source") == "" {
		t.Fatal("version-event must report its data source")
	}
}
