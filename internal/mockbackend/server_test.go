package mockbackend_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"offlinequeue/internal/backend"
	"offlinequeue/internal/domain"
	"offlinequeue/internal/mockbackend"
)

func TestVersionComparisonAndOperationIdentityDedupe(t *testing.T) {
	srv := mockbackend.New()
	ctx := context.Background()

	create, err := srv.Apply(ctx, backend.Request{
		OperationID: "op-create", RecordID: "rec-1", Kind: domain.KindCreate,
		BaseVersion: 0, Fields: map[string]any{"name": "first"},
	})
	if err != nil || create.Version != 1 || !create.Applied {
		t.Fatalf("create receipt=%+v err=%v", create, err)
	}

	_, err = srv.Apply(ctx, backend.Request{
		OperationID: "op-edit-stale", RecordID: "rec-1", Kind: domain.KindUpdate,
		BaseVersion: 1, Fields: map[string]any{"name": "ok"},
	})
	if err != nil {
		t.Fatalf("first update with base v1 should apply: %v", err)
	}

	_, err = srv.Apply(ctx, backend.Request{
		OperationID: "op-edit-conflict", RecordID: "rec-1", Kind: domain.KindUpdate,
		BaseVersion: 1, Fields: map[string]any{"name": "stale"},
	})
	var apiErr *backend.APIError
	if !errors.As(err, &apiErr) || apiErr.Code != "version_conflict" || apiErr.CurrentVersion != 2 || apiErr.HTTPStatus != 409 {
		t.Fatalf("expected version conflict v2, got %+v", err)
	}

	retry, err := srv.Apply(ctx, backend.Request{
		OperationID: "op-create", RecordID: "rec-1", Kind: domain.KindCreate, BaseVersion: 0,
		Fields: map[string]any{"name": "first"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !retry.Duplicate || retry.Version != 1 {
		t.Fatalf("replayed identity must return original receipt with duplicate marker: %+v", retry)
	}
	current, err := srv.GetRecord(ctx, "rec-1")
	if err != nil || current.Version != 2 {
		t.Fatalf("duplicate replay must not advance record version: current=%+v err=%v", current, err)
	}

	deleted, err := srv.Apply(ctx, backend.Request{
		OperationID: "op-delete", RecordID: "rec-1", Kind: domain.KindDelete, BaseVersion: 2,
	})
	if err != nil || deleted.Version != 3 {
		t.Fatalf("delete receipt=%+v err=%v", deleted, err)
	}
	_, err = srv.Apply(ctx, backend.Request{
		OperationID: "op-edit-after-delete", RecordID: "rec-1", Kind: domain.KindUpdate, BaseVersion: 2,
	})
	if !errors.As(err, &apiErr) || apiErr.Code != "record_deleted" || apiErr.HTTPStatus != 410 {
		t.Fatalf("edit after delete should be rejected, got %+v", err)
	}

	state := srv.SnapshotState()
	if got := state["ledger"].([]*domain.Receipt); len(got) != 3 {
		t.Fatalf("ledger should contain three applied identities, got %d", len(got))
	}
}

func TestTimeoutOnceIsConsumedByReplay(t *testing.T) {
	srv := mockbackend.New()
	srv.ArmTimeoutOnce("op-timeout", 10*time.Millisecond)
	ctx := context.Background()
	req := backend.Request{OperationID: "op-timeout", RecordID: "rec-timeout", Kind: domain.KindCreate}

	_, err := srv.Apply(ctx, req)
	var apiErr *backend.APIError
	if !errors.As(err, &apiErr) || !apiErr.Timeout || !apiErr.Retryable || apiErr.Code != "mock_timeout" {
		t.Fatalf("expected one retryable timeout, got %+v", err)
	}
	receipt, err := srv.Apply(ctx, req)
	if err != nil || receipt.Version != 1 || receipt.Duplicate {
		t.Fatalf("retry after consumed timeout should apply once: %+v err=%v", receipt, err)
	}
	state := srv.SnapshotState()
	attempts := state["attempts"].(map[string]int)
	if attempts["op-timeout"] != 2 {
		t.Fatalf("expected two attempts, got %v", attempts)
	}
	if armed := state["timeoutArmed"].([]string); len(armed) != 0 {
		t.Fatalf("timeout policy should be consumed, armed=%v", armed)
	}
}

func TestHTTPReplayAndClientMapping(t *testing.T) {
	srv := mockbackend.New()
	srv.ArmTimeoutOnce("op-http-timeout", 10*time.Millisecond)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	client := mockbackend.NewClient(ts.URL)
	ctx := context.Background()
	req := backend.Request{OperationID: "op-http-timeout", RecordID: "rec-http", Kind: domain.KindCreate}

	_, err := client.Apply(ctx, req)
	var apiErr *backend.APIError
	if !errors.As(err, &apiErr) || apiErr.HTTPStatus != http.StatusGatewayTimeout || !apiErr.Timeout {
		t.Fatalf("HTTP timeout mapping wrong: %+v", err)
	}
	receipt, err := client.Apply(ctx, req)
	if err != nil || receipt.Version != 1 {
		t.Fatalf("HTTP retry should succeed: %+v err=%v", receipt, err)
	}
	record, err := client.GetRecord(ctx, "rec-http")
	if err != nil || record.Version != 1 {
		t.Fatalf("GetRecord failed: %+v err=%v", record, err)
	}
}
