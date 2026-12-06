package fluid

import (
	"errors"
	"sync"
	"testing"
)

func TestSaveBlocksInvalidAndDoesNotMutate(t *testing.T) {
	store := NewStore()
	bad := DefaultConfig("exp-1")
	bad.Body.MinRem = 99

	if _, err := store.Save(bad); err == nil {
		t.Fatal("illegal scale must block the save")
	}
	got := store.Get("exp-1")
	if got.Revision != 0 {
		t.Fatalf("blocked save must not write state, revision=%d", got.Revision)
	}
	if got.Config.Body.MinRem != DefaultConfig("exp-1").Body.MinRem {
		t.Fatal("blocked save must leave the default untouched")
	}
}

func TestSaveIncrementsRevision(t *testing.T) {
	store := NewStore()
	cfg := DefaultConfig("exp-1")
	stored, err := store.Save(cfg)
	if err != nil {
		t.Fatalf("valid save failed: %v", err)
	}
	if stored.Revision != 1 {
		t.Fatalf("first save revision = %d, want 1", stored.Revision)
	}
}

func TestStaleRevisionConflicts(t *testing.T) {
	store := NewStore()
	first, _ := store.Save(DefaultConfig("exp-1"))

	stale := DefaultConfig("exp-1")
	stale.BaseRevision = first.Revision + 99 // deliberately stale, non-zero
	_, err := store.Save(stale)
	var conflict *ConflictError
	if !errors.As(err, &conflict) {
		t.Fatalf("expected ConflictError, got %v", err)
	}
	if conflict.CurrentRevision != first.Revision {
		t.Fatalf("current revision = %d", conflict.CurrentRevision)
	}
}

func TestConcurrentSavesAreIsolatedPerExperiment(t *testing.T) {
	store := NewStore()
	var wg sync.WaitGroup
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func(n int) {
			defer wg.Done()
			cfg := DefaultConfig("exp-concurrent")
			// A valid but distinct caption within bounds and ordering.
			cfg.Caption.MinRem = 0.875
			cfg.Caption.MaxRem = 1
			if _, err := store.Save(cfg); err != nil {
				t.Errorf("concurrent save failed: %v", err)
			}
		}(i)
	}
	wg.Wait()

	got := store.Get("exp-concurrent")
	if got.Revision != 50 {
		t.Fatalf("expected exactly 50 serialized writes, got revision %d", got.Revision)
	}
}

func TestDifferentExperimentsDoNotContend(t *testing.T) {
	store := NewStore()
	if _, err := store.Save(DefaultConfig("alpha")); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Save(DefaultConfig("beta")); err != nil {
		t.Fatal(err)
	}
	if got := store.Get("alpha"); got.Revision != 1 {
		t.Fatalf("alpha revision = %d, want 1", got.Revision)
	}
	if got := store.Get("beta"); got.Revision != 1 {
		t.Fatalf("beta revision = %d, want 1", got.Revision)
	}
}

func TestResetOnlyClearsTargetExperiment(t *testing.T) {
	store := NewStore()
	alpha, _ := store.Save(DefaultConfig("alpha"))
	beta, _ := store.Save(DefaultConfig("beta"))

	reset := store.Reset("alpha")
	if reset.Revision != 0 {
		t.Fatalf("reset alpha revision = %d, want 0", reset.Revision)
	}
	if got := store.Get("beta"); got.Revision != beta.Revision {
		t.Fatal("resetting alpha must not touch beta")
	}
	if got := store.Get("alpha"); got.Revision != 0 {
		t.Fatalf("alpha should be back to default, got revision %d", alpha.Revision)
	}
}
