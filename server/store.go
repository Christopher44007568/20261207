package server

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
)

// Store persists the layout document to a local JSON file with
// optimistic-concurrency checks for concurrent writers.
type Store struct {
	mu   sync.RWMutex
	path string
	doc  *Layout
}

func OpenStore(path string) (*Store, error) {
	s := &Store{path: path}
	data, err := os.ReadFile(path)
	switch {
	case errors.Is(err, os.ErrNotExist):
		s.doc = defaultLayout()
	case err != nil:
		return nil, err
	default:
		var doc Layout
		if err := json.Unmarshal(data, &doc); err != nil {
			return nil, err
		}
		s.doc = &doc
	}
	return s, nil
}

func defaultLayout() *Layout {
	return &Layout{
		Version: 1,
		Slots: []*Slot{
			{ID: "slot-header", Name: "页眉", Content: "站点标题与导航"},
			{ID: "slot-main", Name: "主内容", Content: "正文区域", Children: []*Slot{
				{ID: "slot-article", Name: "文章", Content: "文章正文"},
				{ID: "slot-aside", Name: "侧边栏", Content: "相关链接"},
			}},
			{ID: "slot-footer", Name: "页脚", Content: "版权信息"},
		},
	}
}

// Get returns a deep copy of the current layout.
func (s *Store) Get() *Layout {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneLayout(s.doc)
}

// Version returns the current layout version.
func (s *Store) Version() int64 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.doc.Version
}

// Save validates and persists the layout. baseVersion must match the version
// the writer read; a mismatch is a ConflictError so concurrent edits around
// nested-slot operations are never silently lost.
func (s *Store) Save(l *Layout, baseVersion int64) (*Layout, error) {
	if err := ValidateLayout(l); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.doc.Version != baseVersion {
		return nil, &ConflictError{Expected: baseVersion, Actual: s.doc.Version}
	}
	next := cloneLayout(l)
	next.Version = s.doc.Version + 1
	if err := s.persistLocked(next); err != nil {
		return nil, err
	}
	s.doc = next
	return cloneLayout(next), nil
}

func (s *Store) persistLocked(l *Layout) error {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(l, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func cloneLayout(l *Layout) *Layout {
	data, err := json.Marshal(l)
	if err != nil {
		panic(err)
	}
	var out Layout
	if err := json.Unmarshal(data, &out); err != nil {
		panic(err)
	}
	return &out
}
