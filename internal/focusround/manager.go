package focusround

import (
	"fmt"
	"strings"
	"sync"
	"time"

	"focusoutline/internal/theme"
)

// Manager is the in-memory mock focus-round service. All state is process
// local; the mock never writes outside the process.
type Manager struct {
	mu      sync.Mutex
	catalog Catalog
	config  Config
	rounds  map[string]*Round
	order   []string
	ledger  []Op
	counter int64
}

// NewManager builds a manager with the embedded catalog and default policy.
func NewManager(catalog Catalog, cfg Config) *Manager {
	if cfg.DelayMS <= 0 {
		cfg.DelayMS = 90
	}
	if cfg.Fault.Mode == "" {
		cfg.Fault = FaultConfig{Mode: "fail-once", AtSeq: 2, Code: "FOCUS_RING_OCCLUDED", Reason: "焦点环被悬浮遮挡条覆盖，轮廓不可完整辨认"}
	}
	return &Manager{catalog: catalog, config: cfg, rounds: map[string]*Round{}}
}

// CatalogSnapshot returns the registry.
func (m *Manager) CatalogSnapshot() Catalog { return m.catalog }

// ConfigSnapshot returns the active mock policy.
func (m *Manager) ConfigSnapshot() Config {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.config
}

// UpdateConfig replaces the mock policy after clamping the delay.
func (m *Manager) UpdateConfig(cfg Config) Config {
	if cfg.DelayMS < 0 {
		cfg.DelayMS = 0
	}
	if cfg.DelayMS > 5000 {
		cfg.DelayMS = 5000
	}
	if cfg.Fault.Mode == "" {
		cfg.Fault.Mode = "off"
	}
	m.mu.Lock()
	m.config = cfg
	m.mu.Unlock()
	return cfg
}

// FilterTargets applies kind/query/focusable filters. Kinds empty means all.
func FilterTargets(cat Catalog, f Filters) []Target {
	kindSet := map[string]bool{}
	for _, k := range f.Kinds {
		if k != "" {
			kindSet[strings.ToLower(k)] = true
		}
	}
	q := strings.ToLower(strings.TrimSpace(f.Query))
	out := make([]Target, 0, len(cat.Targets))
	for _, t := range cat.Targets {
		if f.FocusableOnly && !t.Focusable {
			continue
		}
		if len(kindSet) > 0 && !targetMatchesCategories(t, kindSet) {
			continue
		}
		if q != "" {
			hay := strings.ToLower(t.ID + " " + t.Label + " " + t.Coordinate + " " + t.Section)
			if !strings.Contains(hay, q) {
				continue
			}
		}
		out = append(out, t)
	}
	return out
}

// targetMatchesCategories accepts both fine-grained kinds (button/link/tabs/
// switch/...) and the three editor sections (buttons/links/composites), with
// singular/plural tolerance so the UI category filters map cleanly.
func targetMatchesCategories(t Target, wanted map[string]bool) bool {
	candidates := []string{strings.ToLower(t.Kind), strings.ToLower(t.Section)}
	for _, c := range candidates {
		if wanted[c] {
			return true
		}
		if strings.HasSuffix(c, "s") && wanted[c[:len(c)-1]] {
			return true
		}
		if wanted[c+"s"] {
			return true
		}
	}
	return false
}

// PlanTargets orders the filtered cycle with the selected object first when
// it belongs to the filtered set. Selection and filters are snapshotted per
// round, so later UI updates never mutate an existing round.
func PlanTargets(cat Catalog, sel Selection, f Filters) []Target {
	filtered := FilterTargets(cat, f)
	if sel.ObjectID == "" {
		return filtered
	}
	selectedIdx := -1
	byID := map[string]Target{}
	for i, t := range filtered {
		byID[t.ID] = t
		if t.ID == sel.ObjectID {
			selectedIdx = i
		}
	}
	if selectedIdx < 0 {
		if t, ok := findTarget(cat, sel.ObjectID); ok {
			return append([]Target{t}, filtered...)
		}
		return filtered
	}
	ordered := make([]Target, 0, len(filtered))
	ordered = append(ordered, filtered[selectedIdx])
	for i, t := range filtered {
		if i != selectedIdx {
			ordered = append(ordered, t)
		}
	}
	return ordered
}

func findTarget(cat Catalog, id string) (Target, bool) {
	for _, t := range cat.Targets {
		if t.ID == id {
			return t, true
		}
	}
	return Target{}, false
}

func nowRFC3339() string { return time.Now().UTC().Format(time.RFC3339) }

// CreateRound materializes a round from the current selection/filter context
// and the source theme version.
func (m *Manager) CreateRound(req CreateRequest) *Round {
	m.mu.Lock()
	m.counter++
	id := fmt.Sprintf("round-%d-%04d", time.Now().UnixMilli(), m.counter)
	delay := req.DelayMS
	if delay <= 0 {
		delay = m.config.DelayMS
	}
	fault := m.config.Fault
	if req.Fault != nil {
		fault = *req.Fault
	}
	sourceVersion := strings.TrimSpace(req.SourceVersion)
	if sourceVersion == "" {
		sourceVersion = "v1"
	}
	mode := req.Mode
	if mode == "" {
		mode = theme.ModeLight
	}
	planned := PlanTargets(m.catalog, req.Selection, req.Filters)
	r := &Round{
		ID:            id,
		Status:        "running",
		CreatedAt:     nowRFC3339(),
		UpdatedAt:     nowRFC3339(),
		SourceVersion: sourceVersion,
		Mode:          mode,
		Outline:       req.Outline,
		Context:       RoundContext{Selection: req.Selection, Filters: req.Filters},
		Planned:       planned,
		Ops:           []Op{},
		Diffs:         []DiffItem{},
		Recovery:      []RecoveryRecord{},
		Fault:         fault,
		DelayMS:       delay,
	}
	m.rounds[id] = r
	m.order = append(m.order, id)
	m.mu.Unlock()
	return r
}

// GetRound returns a round snapshot.
func (m *Manager) GetRound(id string) (*Round, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.rounds[id]
	return r, ok
}

// ListRounds returns summaries newest first.
func (m *Manager) ListRounds() []*Round {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]*Round, 0, len(m.order))
	for i := len(m.order) - 1; i >= 0; i-- {
		if r, ok := m.rounds[m.order[i]]; ok {
			out = append(out, r)
		}
	}
	return out
}

// Ledger returns every operation row across rounds, oldest first.
func (m *Manager) Ledger() []Op {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Op, len(m.ledger))
	copy(out, m.ledger)
	return out
}

func (m *Manager) appendLedgerLocked(op Op) { m.ledger = append(m.ledger, op) }
