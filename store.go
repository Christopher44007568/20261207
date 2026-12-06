package main

import (
	"errors"
	"fmt"
	"sort"
	"sync"
	"time"
)

// ErrStaleBase 表示请求基于的文档版本已过期（并发冲突）。
var ErrStaleBase = errors.New("stale base version")

// Store 选区范围批注模块的内存状态。
type Store struct {
	mu          sync.Mutex
	versions    []DocVersion
	annotations map[string]*Annotation
	opLog       []OpLogEntry
	nextAnnoID  int
	scenario    string
}

var store = newStore()

func newStore() *Store {
	s := &Store{annotations: map[string]*Annotation{}, scenario: "default"}
	s.versions = append(s.versions, DocVersion{
		ID: 1,
		Paragraphs: []string{
			"选区范围批注工具支持跨段落创建高亮。用户可以从第一段中间拖选到第二段末尾，系统会保存起止锚点与上下文。",
			"当文本被修改后，批注范围会依据锚点重新映射；若选区被拆分或合并，批注进入待确认队列，由用户决定保留或放弃。",
			"删除选区内容不会删除批注本身，批注会被标记失效原因；恢复旧版本时，批注范围将重新映射到该版本。",
		},
		CreatedAt: time.Now(),
		Source:    "seed",
	})
	return s
}

func (s *Store) currentVersion() DocVersion { return s.versions[len(s.versions)-1] }

// logOp 追加操作日志（调用方需已持有锁）。
func (s *Store) logOp(clientID, op string, versionID int, annoID, position string, ok bool, errMsg, detail string) {
	scenario := s.scenario
	if scenario == "" {
		scenario = "default"
	}
	s.opLog = append(s.opLog, OpLogEntry{
		Seq:       len(s.opLog) + 1,
		At:        time.Now(),
		ClientID:  clientID,
		Scenario:  scenario,
		Op:        op,
		VersionID: versionID,
		AnnoID:    annoID,
		Position:  position,
		OK:        ok,
		Error:     errMsg,
		Detail:    detail,
	})
}

// CreateAnnotation 基于当前版本创建批注并解析范围。
func (s *Store) CreateAnnotation(clientID string, a Anchor, comment, text string, fragments []string, baseVersion int) (*Annotation, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cur := s.currentVersion()
	if baseVersion != cur.ID {
		s.logOp(clientID, "create", baseVersion, "", anchorPos(a), false, ErrStaleBase.Error(), "旧响应转入历史")
		return nil, ErrStaleBase
	}
	s.nextAnnoID++
	anno := &Annotation{
		ID:        fmt.Sprintf("anno-%d", s.nextAnnoID),
		Comment:   comment,
		Anchor:    a,
		Text:      text,
		Fragments: fragments,
		Status:    StatusActive,
		VersionID: cur.ID,
		CreatedAt: time.Now(),
		CreatedBy: clientID,
	}
	r, ok := rangeFromAnchor(cur.Paragraphs, a)
	if !ok {
		s.logOp(clientID, "create", cur.ID, anno.ID, anchorPos(a), false, "anchor not found", "")
		return nil, errors.New("anchor not found in current version")
	}
	anno.Ranges = []TextRange{r}
	anno.History = append(anno.History, HistoryEntry{At: time.Now(), VersionID: cur.ID, Action: "create"})
	s.annotations[anno.ID] = anno
	s.logOp(clientID, "create", cur.ID, anno.ID, anchorPos(a), true, "", comment)
	return anno, nil
}

// CopyAnnotation 复制批注：不复制旧页面范围，仅复制评论文本，待用户重新圈选。
func (s *Store) CopyAnnotation(clientID, id string, baseVersion int) (*Annotation, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cur := s.currentVersion()
	src, ok := s.annotations[id]
	if !ok {
		s.logOp(clientID, "copy", baseVersion, id, "", false, "annotation not found", "")
		return nil, errors.New("annotation not found")
	}
	if baseVersion != cur.ID {
		s.logOp(clientID, "copy", baseVersion, id, "", false, ErrStaleBase.Error(), "旧响应转入历史")
		return nil, ErrStaleBase
	}
	s.nextAnnoID++
	cp := &Annotation{
		ID:         fmt.Sprintf("anno-%d", s.nextAnnoID),
		Comment:    src.Comment,
		Status:     StatusPending,
		Reason:     "copied_without_range",
		CopiedFrom: src.ID,
		VersionID:  cur.ID,
		CreatedAt:  time.Now(),
		CreatedBy:  clientID,
	}
	cp.History = append(cp.History, HistoryEntry{
		At: time.Now(), VersionID: cur.ID, Action: "copy",
		Detail: "复制自 " + src.ID + "，未携带旧页面范围",
	})
	s.annotations[cp.ID] = cp
	s.logOp(clientID, "copy", cur.ID, cp.ID, "", true, "", "from="+src.ID)
	return cp, nil
}

func anchorPos(a Anchor) string {
	return fmt.Sprintf("p%d:%d-p%d:%d", a.StartPara, a.StartOffset, a.EndPara, a.EndOffset)
}

// sortedAnnotations 返回按创建时间排序的批注列表。
func (s *Store) sortedAnnotations() []*Annotation {
	out := make([]*Annotation, 0, len(s.annotations))
	for _, a := range s.annotations {
		out = append(out, a)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.Before(out[j].CreatedAt) })
	return out
}
