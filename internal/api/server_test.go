package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
)

func TestSortResultSampleIsDeterministic(t *testing.T) {
	server := httptest.NewServer(NewHandler(t.TempDir()))
	defer server.Close()

	url := server.URL + "/api/accessibility/sort-results?sort=title&direction=asc&selected=a11y-01,a11y-03&focus=a11y-03"
	first := fetchResponse(t, url)
	second := fetchResponse(t, url)

	if first.SampleToken != second.SampleToken {
		t.Fatalf("sample token changed: %q != %q", first.SampleToken, second.SampleToken)
	}
	first.ResponseTime = 0
	second.ResponseTime = 0
	if !reflect.DeepEqual(first, second) {
		t.Fatalf("identical queries returned different samples")
	}
	if first.ResultCount != len(first.Results) || first.ResultCount == 0 {
		t.Fatalf("unexpected result count %d", first.ResultCount)
	}
}

func TestResponseKeepsTimingAndSeparateCounts(t *testing.T) {
	server := httptest.NewServer(NewHandler(t.TempDir()))
	defer server.Close()

	url := server.URL + "/api/accessibility/sort-results?selected=a11y-01,a11y-03,a11y-05"
	response := fetchResponse(t, url)
	if response.ResponseTime <= 0 {
		t.Fatalf("response time was not retained: %f", response.ResponseTime)
	}
	if response.SelectedCount != 3 {
		t.Fatalf("selection count = %d, want 3", response.SelectedCount)
	}
	if len(response.Groups) == 0 {
		t.Fatal("group boundaries are empty")
	}
	if response.Announcement.ResultText != "结果 12 项" ||
		response.Announcement.SelectText != "已选择 3 项" ||
		response.Announcement.GroupText == "" {
		t.Fatalf("counts are not independently readable: %#v", response.Announcement)
	}
}

func TestCancelRestoresManualOrderAndFocus(t *testing.T) {
	server := httptest.NewServer(NewHandler(t.TempDir()))
	defer server.Close()

	url := server.URL + "/api/accessibility/sort-results?sort=title&direction=desc&cancel=1&focus=a11y-04"
	response := fetchResponse(t, url)
	if response.Query.Sort != "manual" || !response.Query.Cancelled {
		t.Fatalf("cancel did not force manual order: %#v", response.Query)
	}
	for index, item := range response.Results {
		if item.Rank != index+1 {
			t.Fatalf("rank at %d is %d, want %d", index, item.Rank, index+1)
		}
	}
	if response.Focus == nil || response.Focus.ID != "a11y-04" || response.Focus.Position != 4 {
		t.Fatalf("focus was not retained after cancel: %#v", response.Focus)
	}
	if response.Announcement.Summary == "" {
		t.Fatal("cancel summary is empty")
	}
}

func TestFilterAndGroupBoundaries(t *testing.T) {
	server := httptest.NewServer(NewHandler(t.TempDir()))
	defer server.Close()

	url := server.URL + "/api/accessibility/sort-results?filter=available&sort=status"
	response := fetchResponse(t, url)
	if response.ResultCount == 0 {
		t.Fatal("available filter returned no results")
	}
	lastEnd := 0
	total := 0
	for _, group := range response.Groups {
		if group.Start != lastEnd+1 || group.End < group.Start || group.Count != group.End-group.Start+1 {
			t.Fatalf("invalid boundary: %#v after end %d", group, lastEnd)
		}
		lastEnd = group.End
		total += group.Count
	}
	if total != response.ResultCount {
		t.Fatalf("group total %d != result count %d", total, response.ResultCount)
	}
}

func TestInvalidQueryAndMethod(t *testing.T) {
	handler := NewHandler(t.TempDir())
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/accessibility/sort-results?sort=bogus", nil))
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", recorder.Code)
	}

	recorder = httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/api/accessibility/sort-results", nil))
	if recorder.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want 405", recorder.Code)
	}

	recorder = httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(
		http.MethodGet,
		"/api/accessibility/sort-results?sort=bogus&cancel=1",
		nil,
	))
	if recorder.Code != http.StatusOK {
		t.Fatalf("cancel status = %d, want 200", recorder.Code)
	}
}

func fetchResponse(t *testing.T, url string) Response {
	t.Helper()
	response, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", response.StatusCode)
	}
	var payload Response
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	return payload
}
