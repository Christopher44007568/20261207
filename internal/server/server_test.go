package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"longlist/internal/catalog"
	"longlist/internal/slicesched"
)

func newTestServer(t *testing.T) *httptest.Server {
	t.Helper()
	cat := catalog.New()
	scheduler := slicesched.New(cat)
	httpServer := httptest.NewServer(New(cat, scheduler).Handler())
	t.Cleanup(httpServer.Close)
	return httpServer
}

func TestRecordsContractReturnsCallOrder(t *testing.T) {
	httpServer := newTestServer(t)
	query := url.Values{
		"page":      {"audit"},
		"start":     {"240"},
		"limit":     {"6"},
		"source":    {"viewport"},
		"requestId": {"browser-1"},
	}
	response, err := http.Get(httpServer.URL + "/api/records?" + query.Encode())
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", response.StatusCode)
	}
	var body struct {
		OK          bool             `json:"ok"`
		Page        string           `json:"page"`
		Start       int              `json:"start"`
		End         int              `json:"end"`
		Slice       int              `json:"slice"`
		Source      string           `json:"source"`
		RequestID   string           `json:"requestId"`
		CallOrder   int64            `json:"callOrder"`
		RecordCount int              `json:"recordCount"`
		Records     []catalog.Record `json:"records"`
	}
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if !body.OK || body.Page != "audit" || body.Slice != 2 {
		t.Fatalf("unexpected body: %#v", body)
	}
	if body.CallOrder != 1 || body.RecordCount != 6 || len(body.Records) != 6 {
		t.Fatalf("call order/count mismatch: %#v", body)
	}
	if body.Source != "viewport" || body.RequestID != "browser-1" {
		t.Fatalf("source/request id mismatch: %#v", body)
	}
	if body.Records[0].Index != 241 || body.Records[len(body.Records)-1].Index != 246 {
		t.Fatalf("record range = %d..%d", body.Records[0].Index, body.Records[len(body.Records)-1].Index)
	}
}

func TestRecordsErrorIncludesReasonAndCoordinate(t *testing.T) {
	httpServer := newTestServer(t)
	query := url.Values{
		"page":   {"missing"},
		"start":  {"0"},
		"limit":  {"120"},
		"source": {"recovery"},
	}
	response, err := http.Get(httpServer.URL + "/api/records?" + query.Encode())
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d", response.StatusCode)
	}
	var body struct {
		OK         bool   `json:"ok"`
		Source     string `json:"source"`
		Coordinate struct {
			Page  string `json:"page"`
			Slice int    `json:"slice"`
			Start int    `json:"start"`
			End   int    `json:"end"`
		} `json:"coordinate"`
		Error struct {
			Code   string `json:"code"`
			Reason string `json:"reason"`
		} `json:"error"`
	}
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body.OK || body.Error.Code != "unknown_page" || body.Error.Reason == "" {
		t.Fatalf("unexpected error body: %#v", body)
	}
	if body.Source != "recovery" || body.Coordinate.Page != "missing" {
		t.Fatalf("coordinate/source missing: %#v", body)
	}
}

func TestSchedulerDifferencesEndpointCarriesSourceAndTodoCoordinate(t *testing.T) {
	httpServer := newTestServer(t)
	response, err := http.Get(httpServer.URL + "/api/scheduler/differences")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var body struct {
		OK          bool                    `json:"ok"`
		Scheduler   string                  `json:"scheduler"`
		Differences []slicesched.Difference `json:"differences"`
		Pending     []slicesched.Entry      `json:"pending"`
	}
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if !body.OK || body.Scheduler != "长列表切片调度器" {
		t.Fatalf("unexpected body: %#v", body)
	}
	if len(body.Differences) != 0 || len(body.Pending) != 0 {
		t.Fatalf("fresh scheduler should have no diff: %#v", body)
	}
}

func TestInjectedSliceFailureUsesGoSchedulerJournal(t *testing.T) {
	httpServer := newTestServer(t)
	query := url.Values{
		"page":        {"orders"},
		"start":       {"360"},
		"limit":       {"120"},
		"source":      {"recovery"},
		"injectError": {"1"},
	}
	response, err := http.Get(httpServer.URL + "/api/records?" + query.Encode())
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusInternalServerError {
		t.Fatalf("status = %d", response.StatusCode)
	}
	var body struct {
		CallOrder int64 `json:"callOrder"`
		Error     struct {
			Code   string `json:"code"`
			Reason string `json:"reason"`
		} `json:"error"`
	}
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body.CallOrder == 0 || body.Error.Code != "slice_failed" || body.Error.Reason == "" {
		t.Fatalf("unexpected body: %#v", body)
	}

	diffResponse, err := http.Get(httpServer.URL + "/api/scheduler/differences")
	if err != nil {
		t.Fatal(err)
	}
	defer diffResponse.Body.Close()
	var diffBody struct {
		Differences []slicesched.Difference `json:"differences"`
	}
	if err := json.NewDecoder(diffResponse.Body).Decode(&diffBody); err != nil {
		t.Fatal(err)
	}
	if len(diffBody.Differences) != 1 {
		t.Fatalf("differences = %#v", diffBody.Differences)
	}
	difference := diffBody.Differences[0]
	if difference.Source != "recovery" || difference.Coordinate.Slice != 3 {
		t.Fatalf("difference = %#v", difference)
	}
	if difference.TodoCoordinate != difference.Coordinate {
		t.Fatalf("todo coordinate = %#v", difference.TodoCoordinate)
	}
}

func TestMetaExposesVirtualizationContract(t *testing.T) {
	httpServer := newTestServer(t)
	response, err := http.Get(httpServer.URL + "/api/meta")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var body struct {
		OK        bool           `json:"ok"`
		Title     string         `json:"title"`
		SliceSize int            `json:"sliceSize"`
		RowHeight int            `json:"rowHeight"`
		Pages     []catalog.Page `json:"pages"`
	}
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if !body.OK || body.Title != "长列表切片调度器" || body.SliceSize != 120 || body.RowHeight != 46 {
		t.Fatalf("unexpected meta: %#v", body)
	}
	if len(body.Pages) != 4 {
		t.Fatalf("pages = %d", len(body.Pages))
	}
}
