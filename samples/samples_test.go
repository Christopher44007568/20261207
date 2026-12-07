package samples

import "testing"

func TestAllSamplesHaveConsistentCheckpoints(t *testing.T) {
	for _, sample := range append(All(), Extra()...) {
		t.Run(sample.ID, func(t *testing.T) {
			if len(sample.Phases) != 3 {
				t.Fatalf("expected enter/wait/exit phases, got %d", len(sample.Phases))
			}
			if sample.Phases[0].Phase != PhaseEnter ||
				sample.Phases[1].Phase != PhaseWait ||
				sample.Phases[2].Phase != PhaseExit {
				t.Fatalf("unexpected phase order: %v", sample.Phases)
			}
			if len(sample.Checkpoints) < 2 {
				t.Fatalf("sample %s needs at least two checkpoints", sample.ID)
			}

			foundRollback := false
			for seq, checkpoint := range sample.Checkpoints {
				if checkpoint.Sequence != seq {
					t.Fatalf("checkpoint sequence gap: %d != %d", checkpoint.Sequence, seq)
				}
				if checkpoint.ID == sample.RollbackCheckpoint {
					foundRollback = true
				}
				for _, el := range checkpoint.Elements {
					if el.VisualState != el.Business {
						t.Fatalf("checkpoint %s element %s drifts: visual %q vs business %q",
							checkpoint.ID, el.ElementID, el.VisualState, el.Business)
					}
					if el.Style == nil {
						t.Fatalf("checkpoint %s element %s has nil style map", checkpoint.ID, el.ElementID)
					}
				}
			}
			if !foundRollback {
				t.Fatalf("rollback checkpoint %q missing", sample.RollbackCheckpoint)
			}
		})
	}
}

func TestByID(t *testing.T) {
	if _, ok := ByID("interrupt-wait"); !ok {
		t.Fatal("expected to find interrupt-wait sample")
	}
	if _, ok := ByID("does-not-exist"); ok {
		t.Fatal("unknown id must report false")
	}
}

func TestReducedMotionAndCancelFlags(t *testing.T) {
	reduced, ok := ByID("reduced-motion")
	if !ok || !reduced.ReducedMotion {
		t.Fatal("reduced-motion sample must carry the flag")
	}
	for _, phase := range reduced.Phases {
		if phase.DelayMS != 0 {
			t.Fatalf("reduced motion phase %s must use zero delay", phase.Phase)
		}
	}

	cancel, ok := ByID("cancel-releases-resources")
	if !ok || !cancel.CancelPath {
		t.Fatal("cancel sample must carry the cancel flag")
	}
}
