package offlinepack

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const stateFile = "state/queue-state.json"

type Hooks struct {
	BeforeItem func(queueItemID string)
	AfterItem  func(queueItemID string, err error)
}

type Engine struct {
	*Store

	mu      sync.RWMutex
	state   *State
	nowFunc func() time.Time
	Hooks   Hooks

	exportMu sync.Mutex
}

func NewEngine(root string) (*Engine, error) {
	store, err := NewStore(root)
	if err != nil {
		return nil, err
	}
	e := &Engine{
		Store:   store,
		nowFunc: time.Now,
	}
	statePath := store.MustResolve(stateFile)
	state := &State{
		SchemaVersion: 1,
		Queue: Queue{
			ID:        "queue-default",
			Name:      "离线审批材料打包队列",
			Items:     map[string]*QueueItem{},
			CreatedAt: e.now(),
			UpdatedAt: e.now(),
		},
		Materials:    map[string]*Material{},
		Versions:     map[string][]MaterialVersion{},
		Instructions: map[string]*Instruction{},
		Records:      []ValidationRecord{},
		History:      []HistoryEntry{},
		Builds:       map[string]*Build{},
		UpdatedAt:    e.now(),
	}
	if err := readJSON(statePath, state); err != nil {
		if !os.IsNotExist(err) {
			return nil, err
		}
		if err := e.saveState(state); err != nil {
			return nil, err
		}
	}
	if state.Records == nil {
		state.Records = []ValidationRecord{}
	}
	if state.History == nil {
		state.History = []HistoryEntry{}
	}
	if state.Builds == nil {
		state.Builds = map[string]*Build{}
	}
	if state.Queue.Items == nil {
		state.Queue.Items = map[string]*QueueItem{}
	}
	e.state = state

	// A process crash or canceled run must not leave staging directories
	// behind. Completed artifacts live under exports/ and are untouched.
	entries, err := os.ReadDir(filepath.Join(store.Root, "tmp", "builds"))
	if err == nil {
		for _, entry := range entries {
			_ = os.RemoveAll(filepath.Join(store.Root, "tmp", "builds", entry.Name()))
		}
	}
	return e, nil
}

func (e *Engine) now() time.Time {
	if e.nowFunc == nil {
		return time.Now()
	}
	return e.nowFunc()
}

func (e *Engine) State() State {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return cloneState(e.state)
}

func (e *Engine) saveState(state *State) error {
	state.UpdatedAt = e.now()
	return writeJSONAtomic(e.MustResolve(stateFile), state)
}

func (e *Engine) save() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.saveState(e.state)
}

func (e *Engine) mutate(fn func(*State) error) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if err := fn(e.state); err != nil {
		return err
	}
	return e.saveState(e.state)
}

func newID(prefix string) string {
	var b [4]byte
	_, _ = rand.Read(b[:])
	return prefix + "-" + strconvFormatInt(time.Now().UnixNano()) + "-" + hex.EncodeToString(b[:])
}

func strconvFormatInt(v int64) string {
	if v == 0 {
		return "0"
	}
	var buf [24]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	return string(buf[i:])
}

func cloneState(in *State) State {
	if in == nil {
		return State{}
	}
	out := *in
	out.Queue.Order = append([]string(nil), in.Queue.Order...)
	out.Queue.Items = make(map[string]*QueueItem, len(in.Queue.Items))
	for id, item := range in.Queue.Items {
		cp := *item
		out.Queue.Items[id] = &cp
	}
	out.Materials = make(map[string]*Material, len(in.Materials))
	for id, m := range in.Materials {
		cp := *m
		if m.Metadata != nil {
			cp.Metadata = make(map[string]string, len(m.Metadata))
			for k, v := range m.Metadata {
				cp.Metadata[k] = v
			}
		}
		out.Materials[id] = &cp
	}
	out.Versions = make(map[string][]MaterialVersion, len(in.Versions))
	for id, vs := range in.Versions {
		out.Versions[id] = append([]MaterialVersion(nil), vs...)
	}
	out.Instructions = make(map[string]*Instruction, len(in.Instructions))
	for id, ins := range in.Instructions {
		cp := *ins
		cp.References = append([]Reference(nil), ins.References...)
		if ins.Metadata != nil {
			cp.Metadata = make(map[string]string, len(ins.Metadata))
			for k, v := range ins.Metadata {
				cp.Metadata[k] = v
			}
		}
		out.Instructions[id] = &cp
	}
	out.Records = append([]ValidationRecord(nil), in.Records...)
	out.History = append([]HistoryEntry(nil), in.History...)
	out.Builds = make(map[string]*Build, len(in.Builds))
	for id, b := range in.Builds {
		cp := *b
		cp.Order = append([]string(nil), b.Order...)
		cp.Processed = append([]string(nil), b.Processed...)
		cp.Failed = cloneStringMap(b.Failed)
		cp.Skipped = cloneStringMap(b.Skipped)
		cp.References = make(map[string]*ManifestReference, len(b.References))
		for k, ref := range b.References {
			rc := *ref
			rc.UsedBy = append([]string(nil), ref.UsedBy...)
			cp.References[k] = &rc
		}
		if b.Manifest != nil {
			mc := *b.Manifest
			mc.Order = append([]string(nil), b.Manifest.Order...)
			mc.Items = append([]ManifestItem(nil), b.Manifest.Items...)
			mc.References = append([]ManifestReference(nil), b.Manifest.References...)
			out.Builds[id] = &cp
			cp.Manifest = &mc
		} else {
			out.Builds[id] = &cp
		}
	}
	return out
}

func cloneStringMap(in map[string]string) map[string]string {
	if len(in) == 0 {
		return map[string]string{}
	}
	out := make(map[string]string, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}
