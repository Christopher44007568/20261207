// Package evidence 负责布局稳定性回归的历史证据持久化。
//
// 证据为只追加（append-only）：每次回归运行保存一个完整 run 包与索引行；
// “清理场景”只记录清理动作并返回保留的证据数量，绝不删除历史证据。
package evidence

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// ItemRecord 是一次运行中单个场景的证据。
type ItemRecord struct {
	ScenarioID string          `json:"scenarioId"`
	Title      string          `json:"title,omitempty"`
	Policy     json.RawMessage `json:"policy,omitempty"`
	Before     json.RawMessage `json:"before,omitempty"`
	After      json.RawMessage `json:"after,omitempty"`
	Result     json.RawMessage `json:"result,omitempty"`
	Error      string          `json:"error,omitempty"`
}

// Bundle 是一次回归运行（可含多个并发场景）的完整证据包。
type Bundle struct {
	RunID     string       `json:"runId"`
	CreatedAt time.Time    `json:"createdAt"`
	Mode      string       `json:"mode,omitempty"` // single | batch
	Items     []ItemRecord `json:"items"`
}

// Meta 是证据索引中的一行，用于历史列表。
type Meta struct {
	RunID      string    `json:"runId"`
	CreatedAt  time.Time `json:"createdAt"`
	ScenarioID string    `json:"scenarioId"`
	Title      string    `json:"title,omitempty"`
	Verdict    string    `json:"verdict,omitempty"`
	Moved      int       `json:"moved"`
	Hidden     int       `json:"hidden"`
	Accepted   int       `json:"accepted"`
	Status     string    `json:"status"` // result | error
}

// CleanupRecord 记录一次“清理场景”动作。
type CleanupRecord struct {
	At                time.Time `json:"at"`
	Action            string    `json:"action"`
	ScenarioID        string    `json:"scenarioId"`
	PreservedEvidence int       `json:"preservedEvidence"`
}

// Store 是基于文件的证据存储，并发安全。
type Store struct {
	dir string
	mu  sync.Mutex
}

// New 创建/打开证据目录。
func New(dir string) (*Store, error) {
	if strings.TrimSpace(dir) == "" {
		dir = filepath.Join(".data", "evidence")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, fmt.Errorf("create evidence dir: %w", err)
	}
	return &Store{dir: dir}, nil
}

// Dir 返回证据目录。
func (s *Store) Dir() string { return s.dir }

func (s *Store) bundlePath(runID string) string {
	safe := strings.NewReplacer("/", "_", "..", "_", " ", "_").Replace(runID)
	return filepath.Join(s.dir, "runs", safe+".json")
}

func (s *Store) indexPath() string   { return filepath.Join(s.dir, "evidence-index.jsonl") }
func (s *Store) cleanupPath() string { return filepath.Join(s.dir, "cleanup.jsonl") }

// SaveBundle 原子写入完整 run 包，并向索引追加每个场景的元数据。
func (s *Store) SaveBundle(b *Bundle, metas []Meta) error {
	if b == nil || b.RunID == "" {
		return errors.New("evidence: bundle runId is required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	runsDir := filepath.Join(s.dir, "runs")
	if err := os.MkdirAll(runsDir, 0o755); err != nil {
		return err
	}
	payload, err := json.MarshalIndent(b, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.bundlePath(b.RunID) + ".tmp"
	if err := os.WriteFile(tmp, payload, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, s.bundlePath(b.RunID)); err != nil {
		return err
	}

	f, err := os.OpenFile(s.indexPath(), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	bw := bufio.NewWriter(f)
	enc := json.NewEncoder(bw)
	for i := range metas {
		if metas[i].RunID == "" {
			metas[i].RunID = b.RunID
		}
		if metas[i].CreatedAt.IsZero() {
			metas[i].CreatedAt = b.CreatedAt
		}
		if err := enc.Encode(metas[i]); err != nil {
			return err
		}
	}
	return bw.Flush()
}

// List 返回证据索引（最新在前），可按场景过滤。
func (s *Store) List(scenarioID string) ([]Meta, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.readIndexLocked(scenarioID)
}

func (s *Store) readIndexLocked(scenarioID string) ([]Meta, error) {
	f, err := os.Open(s.indexPath())
	if errors.Is(err, os.ErrNotExist) {
		return []Meta{}, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()

	var out []Meta
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1024*1024), 16*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var m Meta
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			continue
		}
		if scenarioID != "" && m.ScenarioID != scenarioID {
			continue
		}
		out = append(out, m)
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out, nil
}

// Get 读取一个完整 run 证据包。
func (s *Store) Get(runID string) (*Bundle, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	payload, err := os.ReadFile(s.bundlePath(runID))
	if err != nil {
		return nil, err
	}
	var b Bundle
	if err := json.Unmarshal(payload, &b); err != nil {
		return nil, err
	}
	return &b, nil
}

// PreservedCount 统计某场景已保存的证据条数（清理场景后仍保留）。
func (s *Store) PreservedCount(scenarioID string) (int, error) {
	metas, err := s.List(scenarioID)
	if err != nil {
		return 0, err
	}
	return len(metas), nil
}

// CleanScenario 记录清理动作；不删除任何证据文件，返回保留证据数。
func (s *Store) CleanScenario(scenarioID string) (int, CleanupRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	metas, err := s.readIndexLocked(scenarioID)
	if err != nil {
		return 0, CleanupRecord{}, err
	}
	rec := CleanupRecord{At: time.Now().UTC(), Action: "clean-scenario", ScenarioID: scenarioID, PreservedEvidence: len(metas)}
	f, err := os.OpenFile(s.cleanupPath(), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return len(metas), rec, err
	}
	defer f.Close()
	if err := json.NewEncoder(f).Encode(rec); err != nil {
		return len(metas), rec, err
	}
	return len(metas), rec, nil
}
