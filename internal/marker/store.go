package marker

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"readingmarker/internal/document"
)

var (
	ErrSessionNotFound    = errors.New("editing session not found")
	ErrSessionClosed      = errors.New("editing session is closed")
	ErrConflictNotFound   = errors.New("conflict not found")
	ErrConflictResolved   = errors.New("conflict already resolved")
	ErrOrphanNotFound     = errors.New("pending item not found")
	ErrCheckpointNotFound = errors.New("checkpoint not found")
	ErrRunNotFound        = errors.New("run not found")
	ErrParagraphUnknown   = errors.New("paragraph not found")
	ErrUnknownStatus      = errors.New("unknown marker status")
)

type Store struct {
	mu          sync.RWMutex
	clock       func() time.Time
	doc         *document.Document
	revision    int
	seq         int64
	marks       map[string]*Mark
	pending     map[string]*PendingItem
	sessions    map[string]*Session
	conflicts   map[string]*Conflict
	checkpoints map[string]*Checkpoint
	rollbacks   []*RollbackRecord
	runs        map[string]*Run
	runOrder    []string
	appliedKeys map[string]struct{}
}

func NewStore(doc *document.Document) *Store {
	if doc == nil {
		doc = document.SeedDocument()
	}
	return &Store{
		clock:       time.Now,
		doc:         doc,
		revision:    doc.Revision,
		marks:       make(map[string]*Mark),
		pending:     make(map[string]*PendingItem),
		sessions:    make(map[string]*Session),
		conflicts:   make(map[string]*Conflict),
		checkpoints: make(map[string]*Checkpoint),
		runs:        make(map[string]*Run),
		appliedKeys: make(map[string]struct{}),
	}
}

func (s *Store) SetClock(clock func() time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if clock != nil {
		s.clock = clock
	}
}

func (s *Store) nowLocked() time.Time {
	if s.clock == nil {
		return time.Now()
	}
	return s.clock()
}

func (s *Store) nextIDLocked(prefix string) string {
	s.seq++
	return fmt.Sprintf("%s-%d", prefix, s.seq)
}

func (s *Store) NextParagraphID(chapterID string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	chapterNumber := 0
	for _, chapter := range s.doc.Chapters {
		if chapter.ID == chapterID {
			chapterNumber = chapter.Order
			break
		}
	}
	if chapterNumber == 0 {
		chapterNumber = len(s.doc.Chapters) + 1
	}
	return fmt.Sprintf("p-ch%d-x%d", chapterNumber, s.seq+1)
}

func (s *Store) Document() *document.Document {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.doc.Clone()
}

func (s *Store) Revision() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.revision
}

func (s *Store) Mark(paragraphID string) (*Mark, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	mark, ok := s.marks[paragraphID]
	if !ok {
		return nil, false
	}
	clone := cloneMark(mark)
	return &clone, true
}

func (s *Store) Marks() []*Mark {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.orderedMarksLocked()
}

func (s *Store) orderedMarksLocked() []*Mark {
	result := make([]*Mark, 0, len(s.marks))
	for _, paragraph := range s.doc.Paragraphs {
		if mark, ok := s.marks[paragraph.ID]; ok {
			clone := cloneMark(mark)
			result = append(result, &clone)
		}
	}
	for id, mark := range s.marks {
		if _, inDocument := s.doc.Paragraph(id); inDocument {
			continue
		}
		clone := cloneMark(mark)
		result = append(result, &clone)
	}
	return result
}

func cloneMark(mark *Mark) Mark {
	if mark == nil {
		return Mark{}
	}
	clone := *mark
	clone.History = append([]HistoryEvent(nil), mark.History...)
	return clone
}

func cloneDraftMap(input map[string]Draft) map[string]Draft {
	result := make(map[string]Draft, len(input))
	for key, value := range input {
		result[key] = value
	}
	return result
}

func (s *Store) Summarize() ([]SummaryRow, OverallSummary) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	rows := make([]SummaryRow, 0, len(s.doc.Chapters))
	overall := OverallSummary{PendingCount: len(s.pending)}
	for _, chapter := range s.doc.Chapters {
		row := SummaryRow{ChapterID: chapter.ID, Title: chapter.Title, Order: chapter.Order}
		for _, paragraph := range s.doc.Paragraphs {
			if paragraph.ChapterID != chapter.ID {
				continue
			}
			row.Total++
			status := StatusUnmarked
			if mark, ok := s.marks[paragraph.ID]; ok {
				status = mark.Status
			}
			switch status {
			case StatusRead:
				row.Read++
			case StatusSkipped:
				row.Skipped++
			case StatusReview:
				row.Review++
			default:
				row.Unmarked++
			}
		}
		row.Handled = row.Read + row.Skipped + row.Review
		row.ReadPercent = percent(row.Read, row.Total)
		row.HandledPercent = percent(row.Handled, row.Total)
		rows = append(rows, row)
		overall.Total += row.Total
		overall.Read += row.Read
		overall.Skipped += row.Skipped
		overall.Review += row.Review
		overall.Unmarked += row.Unmarked
		overall.Handled += row.Handled
	}
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].Order < rows[j].Order })
	overall.ReadPercent = percent(overall.Read, overall.Total)
	overall.HandledPercent = percent(overall.Handled, overall.Total)
	return rows, overall
}

func percent(value, total int) float64 {
	if total == 0 {
		return 0
	}
	return math.Round(float64(value) * 100 / float64(total))
}

func (s *Store) Snapshot() Snapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()
	checkpoints := make([]*Checkpoint, 0, len(s.checkpoints))
	for _, checkpoint := range s.checkpoints {
		clone := *checkpoint
		clone.Marks = append([]Mark(nil), checkpoint.Marks...)
		checkpoints = append(checkpoints, &clone)
	}
	runs := make([]*Run, 0, len(s.runOrder))
	for _, id := range s.runOrder {
		if run, ok := s.runs[id]; ok {
			runs = append(runs, cloneRun(run))
		}
	}
	conflicts := make([]*Conflict, 0, len(s.conflicts))
	for _, conflict := range s.conflicts {
		clone := *conflict
		conflicts = append(conflicts, &clone)
	}
	pending := make([]*PendingItem, 0, len(s.pending))
	for _, item := range s.pending {
		clone := *item
		pending = append(pending, &clone)
	}
	return Snapshot{
		Document:    s.doc.Clone(),
		Revision:    s.revision,
		Marks:       s.orderedMarksLocked(),
		Pending:     pending,
		Checkpoints: checkpoints,
		Rollbacks:   append([]*RollbackRecord(nil), s.rollbacks...),
		Runs:        runs,
		Conflicts:   conflicts,
	}
}

func cloneRun(run *Run) *Run {
	if run == nil {
		return nil
	}
	clone := *run
	clone.BranchIDs = append([]string(nil), run.BranchIDs...)
	clone.RetriedBranchIDs = append([]string(nil), run.RetriedBranchIDs...)
	clone.Results = make([]*BranchResult, len(run.Results))
	for i, result := range run.Results {
		if result == nil {
			continue
		}
		resultClone := *result
		resultClone.Items = append([]BranchItem(nil), result.Items...)
		clone.Results[i] = &resultClone
	}
	clone.Differences = append([]Difference(nil), run.Differences...)
	return &clone
}

func SaveSnapshot(path string, snapshot Snapshot) error {
	if path == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	payload, err := json.MarshalIndent(map[string]any{
		"apiVersion": "readingmarker.rm.v1",
		"data":       snapshot,
	}, "", "  ")
	if err != nil {
		return err
	}
	tempPath := path + ".tmp"
	if err := os.WriteFile(tempPath, payload, 0o600); err != nil {
		return err
	}
	return os.Rename(tempPath, path)
}

func LoadSnapshot(path string) (*Snapshot, error) {
	payload, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var envelope struct {
		Data Snapshot `json:"data"`
	}
	if err := json.Unmarshal(payload, &envelope); err != nil {
		return nil, err
	}
	return &envelope.Data, nil
}
