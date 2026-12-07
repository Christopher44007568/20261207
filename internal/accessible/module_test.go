package accessible

import "testing"

func TestBoundaryMatchesCurrentScenario(t *testing.T) {
	m := NewModule()
	if got := m.Scenario(); got != ScenarioStandard {
		t.Fatalf("default scenario = %q, want %q", got, ScenarioStandard)
	}
	snap := m.Boundary()
	if snap.Scenario != ScenarioStandard {
		t.Fatalf("snapshot scenario = %q", snap.Scenario)
	}
	if len(snap.Groups) == 0 || len(snap.Items) == 0 {
		t.Fatal("standard scenario must produce groups and items")
	}
}

func TestSwitchScenario(t *testing.T) {
	m := NewModule()
	if err := m.Switch(ScenarioDense); err != nil {
		t.Fatalf("switch: %v", err)
	}
	snap := m.Boundary()
	if snap.Scenario != ScenarioDense {
		t.Fatalf("scenario = %q, want %q", snap.Scenario, ScenarioDense)
	}
	if len(snap.Items) != 54 {
		t.Fatalf("dense items = %d, want 54", len(snap.Items))
	}
}

func TestSwitchUnknownScenarioKeepsCurrent(t *testing.T) {
	m := NewModule()
	if err := m.Switch("nope"); err == nil {
		t.Fatal("expected error for unknown scenario")
	}
	if got := m.Scenario(); got != ScenarioStandard {
		t.Fatalf("scenario changed to %q after failed switch", got)
	}
}

func TestStableIdentityAcrossScenarios(t *testing.T) {
	for _, name := range Scenarios() {
		m := NewModule()
		if err := m.Switch(name); err != nil {
			t.Fatalf("switch %s: %v", name, err)
		}
		snap := m.Boundary()
		seen := map[string]bool{}
		groups := map[string]bool{}
		for _, g := range snap.Groups {
			groups[g.ID] = true
		}
		for _, it := range snap.Items {
			if it.ID == "" {
				t.Fatalf("%s: item with empty ID", name)
			}
			if seen[it.ID] {
				t.Fatalf("%s: duplicate item ID %q", name, it.ID)
			}
			seen[it.ID] = true
			if !groups[it.GroupID] {
				t.Fatalf("%s: item %q references unknown group %q", name, it.ID, it.GroupID)
			}
		}
	}
}

func TestBoundaryDataContainsEdgeCases(t *testing.T) {
	m := NewModule()
	if err := m.Switch(ScenarioStandard); err != nil {
		t.Fatal(err)
	}
	snap := m.Boundary()
	var missingAssignee int
	for _, it := range snap.Items {
		if it.Assignee == "" {
			missingAssignee++
		}
	}
	if missingAssignee == 0 {
		t.Fatal("standard scenario should include items missing preconditions")
	}

	if err := m.Switch(ScenarioEmptyGroup); err != nil {
		t.Fatal(err)
	}
	snap = m.Boundary()
	count := map[string]int{}
	for _, it := range snap.Items {
		count[it.GroupID]++
	}
	if count["empty"] != 0 {
		t.Fatal("empty-group scenario must keep the empty group empty")
	}
}
