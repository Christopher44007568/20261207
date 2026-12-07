// Package simulator produces deterministic slot fallback content entries
// with the field contract consumed by the slot fallback content manager.
package simulator

import (
	"fmt"
	"math/rand"
)

// Field contract for a single slot fallback content entry.
const (
	FieldEntryID   = "entry_id"
	FieldSlotName  = "slot_name"
	FieldKind      = "kind"
	FieldContent   = "content"
	FieldLayer     = "layer"
	FieldSource    = "source"
	FieldVersion   = "version"
	FieldAt        = "at"
	FieldReplayOf  = "replay_of"
	FieldFocusID   = "focus_id"
	FieldSelection = "selection"
)

// Kinds of manager operations.
const (
	KindUpsert  = "upsert"  // insert or replace fallback content
	KindRemove  = "remove"  // remove fallback content for a slot
	KindReplay  = "replay"  // re-import of an already decided entry
	KindLate    = "late"    // result arriving after the slot was already decided
	KindMissing = "missing" // references a named slot that is not declared
)

// Sources of simulated data.
const (
	SourceFeed    = "feed"
	SourceImport  = "import"
	SourceReplay  = "replay"
	SourceRepair  = "repair-queue"
	SourceFixture = "fixture"
)

// Entry is one simulated record using the agreed JSON field names.
type Entry struct {
	EntryID   string         `json:"entry_id"`
	SlotName  string         `json:"slot_name"`
	Kind      string         `json:"kind"`
	Content   string         `json:"content,omitempty"`
	Layer     int            `json:"layer"`
	Source    string         `json:"source"`
	Version   int            `json:"version"`
	At        int64          `json:"at"`
	ReplayOf  string         `json:"replay_of,omitempty"`
	FocusID   string         `json:"focus_id,omitempty"`
	Selection map[string]any `json:"selection,omitempty"`
}

var contentPool = []string{
	"默认提示文字",
	"暂无数据，稍后再试",
	"占位图片说明",
	"匿名用户昵称",
	"通用回退按钮",
}

// Simulator generates entries from a seeded RNG so test runs are repeatable.
type Simulator struct {
	rng       *rand.Rand
	seq       int
	nowMillis int64
}

// New returns a simulator seeded for deterministic output.
func New(seed int64, startMillis int64) *Simulator {
	return &Simulator{rng: rand.New(rand.NewSource(seed)), nowMillis: startMillis}
}

func (s *Simulator) nextID() string {
	s.seq++
	return fmt.Sprintf("e-%04d", s.seq)
}

func (s *Simulator) tick() int64 {
	s.nowMillis += int64(250 + s.rng.Intn(750))
	return s.nowMillis
}

// Batch returns n ordinary entries distributed across the given slot names.
func (s *Simulator) Batch(slotNames []string, n int) []Entry {
	out := make([]Entry, 0, n)
	for i := 0; i < n; i++ {
		slot := slotNames[s.rng.Intn(len(slotNames))]
		layer := 1 + s.rng.Intn(3)
		out = append(out, Entry{
			EntryID:  s.nextID(),
			SlotName: slot,
			Kind:     KindUpsert,
			Content:  contentPool[s.rng.Intn(len(contentPool))],
			Layer:    layer,
			Source:   SourceFeed,
			Version:  1,
			At:       s.tick(),
			FocusID:  fmt.Sprintf("focus-%s-%d", slot, layer),
		})
	}
	return out
}

// EdgeCases returns the fixed set of boundary scenarios used in repeatable tests.
// The fixture deliberately includes empty content (skip), a duplicated slot
// name (to-repair), a missing named slot and a late/replayed decision.
func (s *Simulator) EdgeCases(declaredSlots map[string]bool) []Entry {
	missingName := "undeclared-slot"
	for name := range declaredSlots {
		if !declaredSlots[name] {
			missingName = name
		}
	}
	first := "header"
	if !declaredSlots[first] {
		for name := range declaredSlots {
			first = name
			break
		}
	}
	return []Entry{
		{
			EntryID: s.nextID(), SlotName: first, Kind: KindUpsert,
			Content: "回退标题", Layer: 1, Source: SourceFixture,
			Version: 1, At: s.tick(), FocusID: "focus-header-1",
		},
		{
			EntryID: s.nextID(), SlotName: first, Kind: KindUpsert,
			Content: "重复名称的回退", Layer: 2, Source: SourceFixture,
			Version: 1, At: s.tick(), FocusID: "focus-header-2",
		},
		{
			EntryID: s.nextID(), SlotName: "blank", Kind: KindUpsert,
			Content: "", Layer: 1, Source: SourceImport,
			Version: 1, At: s.tick(),
		},
		{
			EntryID: s.nextID(), SlotName: missingName, Kind: KindMissing,
			Content: "指向未声明插槽", Layer: 1, Source: SourceImport,
			Version: 1, At: s.tick(),
		},
		{
			EntryID: s.nextID(), SlotName: first, Kind: KindReplay,
			Content: "迟到的旧回退", Layer: 1, Source: SourceReplay,
			Version: 1, At: s.tick(), ReplayOf: "e-0001",
		},
	}
}

// Replay wraps an existing entry as a late, replayed result. The original
// entry id is retained in replay_of so the manager can reuse the decision.
func (s *Simulator) Replay(original Entry) Entry {
	return Entry{
		EntryID:  s.nextID(),
		SlotName: original.SlotName,
		Kind:     KindLate,
		Content:  original.Content,
		Layer:    original.Layer,
		Source:   SourceReplay,
		Version:  original.Version,
		At:       s.tick(),
		ReplayOf: original.EntryID,
		FocusID:  original.FocusID,
	}
}
