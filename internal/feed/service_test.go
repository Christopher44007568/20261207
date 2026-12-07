package feed

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestServiceReleasesInArrivalOrderAndPreservesIdentity(t *testing.T) {
	service := NewService()
	defer service.Close()

	first, err := service.Submit(context.Background(), Request{
		ID: "req-first", Target: "following", Cursor: "2",
	})
	if err != nil {
		t.Fatal(err)
	}
	second, err := service.Submit(context.Background(), Request{
		ID: "req-second", Target: "discover", Cursor: "0",
	})
	if err != nil {
		t.Fatal(err)
	}
	third, err := service.Submit(context.Background(), Request{
		ID: "req-third", Target: "nearby", Cursor: "1",
	})
	if err != nil {
		t.Fatal(err)
	}

	gotFirst := <-first
	gotSecond := <-second
	gotThird := <-third

	if gotFirst.RequestID != "req-first" || gotSecond.RequestID != "req-second" || gotThird.RequestID != "req-third" {
		t.Fatalf("request identity changed: %q %q %q",
			gotFirst.RequestID, gotSecond.RequestID, gotThird.RequestID)
	}
	if gotFirst.Sequence != 1 || gotSecond.Sequence != 2 || gotThird.Sequence != 3 {
		t.Fatalf("release order changed: %d %d %d",
			gotFirst.Sequence, gotSecond.Sequence, gotThird.Sequence)
	}
	if gotFirst.Target != "following" || gotSecond.Target != "discover" || gotThird.Target != "nearby" {
		t.Fatalf("target context changed: %q %q %q",
			gotFirst.Target, gotSecond.Target, gotThird.Target)
	}
}

func TestServiceRequiresPrerequisitesAndKnownTarget(t *testing.T) {
	service := NewService()
	defer service.Close()

	_, err := service.Submit(context.Background(), Request{Target: "following"})
	if !errors.Is(err, ErrMissingPrerequisite) {
		t.Fatalf("missing request ID: got %v", err)
	}

	_, err = service.Submit(context.Background(), Request{ID: "req", Target: ""})
	if !errors.Is(err, ErrMissingPrerequisite) {
		t.Fatalf("missing target: got %v", err)
	}

	_, err = service.Submit(context.Background(), Request{ID: "req", Target: "invented"})
	if !errors.Is(err, ErrUnknownTarget) {
		t.Fatalf("unknown target: got %v", err)
	}

	_, err = service.Submit(context.Background(), Request{ID: "req", Target: "following", Cursor: "bad"})
	if !errors.Is(err, ErrMissingPrerequisite) {
		t.Fatalf("invalid cursor: got %v", err)
	}
}

func TestSnapshotKeepsTargetItemsAndCursor(t *testing.T) {
	service := NewService()
	defer service.Close()

	response, err := service.Submit(context.Background(), Request{
		ID: "req-items", Target: "nearby", Limit: 3,
	})
	if err != nil {
		t.Fatal(err)
	}
	result := <-response
	if len(result.Items) != 3 {
		t.Fatalf("got %d items, want 3", len(result.Items))
	}
	if result.NextCursor != "3" {
		t.Fatalf("next cursor = %q, want 3", result.NextCursor)
	}
	for _, item := range result.Items {
		if !strings.Contains(item.ID, "req-items") {
			t.Fatalf("item identity lost: %q", item.ID)
		}
	}
	if result.ArrivedAt.IsZero() || result.ReleasedAt.Before(result.ArrivedAt) {
		t.Fatal("timestamps were not preserved")
	}
}

func TestCanceledContextDoesNotBreakOrdering(t *testing.T) {
	service := NewService()
	defer service.Close()

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	canceled, err := service.Submit(ctx, Request{ID: "req-canceled", Target: "following"})
	if err != nil {
		t.Fatal(err)
	}
	healthy, err := service.Submit(context.Background(), Request{ID: "req-healthy", Target: "following"})
	if err != nil {
		t.Fatal(err)
	}

	select {
	case first := <-canceled:
		if first.RequestID != "req-canceled" {
			t.Fatalf("got %q", first.RequestID)
		}
	case <-time.After(time.Second):
		t.Fatal("canceled context stayed queued")
	}
	select {
	case second := <-healthy:
		if second.RequestID != "req-healthy" || second.Sequence != 2 {
			t.Fatalf("second response changed: %+v", second)
		}
	case <-time.After(time.Second):
		t.Fatal("healthy request did not release")
	}
}
