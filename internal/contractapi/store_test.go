package contractapi

import (
	"fmt"
	"sync"
	"testing"
)

func int64Pointer(value int64) *int64    { return &value }
func intPointer(value int) *int          { return &value }
func stringPointer(value string) *string { return &value }

func TestRollbackPreservesUpdatedRecordNewerThanCheckpoint(t *testing.T) {
	store := NewStore()
	_, err := store.Modify(ModifyRequest{
		Kind:   "record",
		Source: "seed",
		Record: &RecordInput{ID: "r1", Value: map[string]any{"name": "checkpoint-value"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	checkpoint := store.CreateCheckpoint(CreateCheckpointRequest{Label: "before concurrent edit"})

	var wg sync.WaitGroup
	errCh := make(chan error, 6)
	tasks := []func(){
		func() {
			_, err := store.Modify(ModifyRequest{
				Kind:     "contract",
				Source:   "concurrent-contract",
				Contract: &ContractPatch{EventContractVersion: intPointer(3), BindingProfile: stringPointer("experimental-v3")},
			})
			errCh <- err
		},
		func() {
			_, err := store.Modify(ModifyRequest{
				Kind:                  "record",
				Source:                "concurrent-update",
				ExpectedRecordVersion: int64Pointer(1),
				Record:                &RecordInput{ID: "r1", Value: map[string]any{"name": "newer-than-checkpoint"}},
			})
			errCh <- err
		},
	}
	for i := 0; i < 4; i++ {
		index := i
		tasks = append(tasks, func() {
			_, err := store.Modify(ModifyRequest{
				Kind:   "record",
				Source: "concurrent-create",
				Record: &RecordInput{ID: fmt.Sprintf("r%d", index+2), Value: map[string]any{"index": index}},
			})
			errCh <- err
		})
	}
	for _, task := range tasks {
		wg.Add(1)
		go func(task func()) {
			defer wg.Done()
			task()
		}(task)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		if err != nil {
			t.Fatal(err)
		}
	}

	rollback, err := store.Rollback(checkpoint.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !rollback.OK || rollback.RestoredContract.EventContractVersion != 2 {
		t.Fatalf("contract not restored: %+v", rollback.RestoredContract)
	}

	state := store.State()
	records := make(map[string]Record, len(state.Records))
	for _, record := range state.Records {
		records[record.ID] = record
	}
	r1, ok := records["r1"]
	if !ok {
		t.Fatal("r1 missing after rollback")
	}
	value, ok := r1.Value.(map[string]any)
	if !ok || value["name"] != "newer-than-checkpoint" || r1.Version != 2 {
		t.Fatalf("newer r1 not preserved: record=%+v", r1)
	}
	for i := 2; i <= 5; i++ {
		id := fmt.Sprintf("r%d", i)
		if _, ok := records[id]; !ok {
			t.Fatalf("created record %s missing after rollback", id)
		}
	}

	preservedIDs := make(map[string]PreservedRecord)
	for _, preserved := range rollback.Preserved {
		preservedIDs[preserved.ID] = preserved
	}
	if preservedIDs["r1"].Reason != "newer_than_checkpoint" {
		t.Fatalf("r1 preserve reason = %q", preservedIDs["r1"].Reason)
	}
	for i := 2; i <= 5; i++ {
		id := fmt.Sprintf("r%d", i)
		if preservedIDs[id].Reason != "created_after_checkpoint" {
			t.Fatalf("%s preserve reason = %q", id, preservedIDs[id].Reason)
		}
	}
}

func TestRollbackUnknownCheckpointReturnsStoreError(t *testing.T) {
	store := NewStore()
	_, err := store.Rollback("missing")
	storeError, ok := err.(*StoreError)
	if !ok || storeError.Status != 404 || storeError.Code != "NOT_FOUND" {
		t.Fatalf("unexpected error: %#v", err)
	}
}
