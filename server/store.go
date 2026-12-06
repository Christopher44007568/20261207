package main

import "sync"

// Field 审批单字段。Required 且 Value 为空即为缺失字段。
type Field struct {
	Key      string `json:"key"`
	Label    string `json:"label"`
	Value    string `json:"value"`
	Required bool   `json:"required"`
}

// TableRow 明细表一行。
type TableRow struct {
	Item   string  `json:"item"`
	Spec   string  `json:"spec"`
	Qty    int     `json:"qty"`
	Amount float64 `json:"amount"`
}

// Signature 签名区条目。
type Signature struct {
	Role   string `json:"role"`
	Name   string `json:"name"`
	Date   string `json:"date"`
	Signed bool   `json:"signed"`
}

// Content 某一版本的审批单内容。
type Content struct {
	RecordID   string      `json:"recordId"`
	Version    int         `json:"version"`
	Title      string      `json:"title"`
	Fields     []Field     `json:"fields"`
	Rows       []TableRow  `json:"rows"`
	Signatures []Signature `json:"signatures"`
	UpdatedAt  string      `json:"updatedAt"`
}

// Draft 打印审环节中某条记录的草稿，按记录隔离。
type Draft struct {
	RecordID string            `json:"recordId"`
	Version  int               `json:"version"`
	Edits    map[string]string `json:"edits"`
	Remark   string            `json:"remark"`
}

// Checkpoint 模块检查点。回退后其后的版本成为只读历史。
type Checkpoint struct {
	ID        string `json:"id"`
	CreatedAt string `json:"createdAt"`
	Note      string `json:"note"`
}

// PreviewResult 打印预览结果，按内容版本区分。
type PreviewResult struct {
	RecordID      string   `json:"recordId"`
	Version       int      `json:"version"`
	ResultVersion int      `json:"resultVersion"`
	PageCount     int      `json:"pageCount"`
	MissingFields []string `json:"missingFields"`
	Warnings      []string `json:"warnings"`
	CreatedAt     string   `json:"createdAt"`
}

type store struct {
	mu          sync.Mutex
	records     []string             // 打印审环节中的批量记录
	contents    map[string][]Content // recordID -> 版本序列
	drafts      map[string]*Draft    // recordID -> 草稿
	previews    map[string][]PreviewResult
	checkpoints []Checkpoint
	// rolledBackTo 非空表示模块已回退到该检查点，
	// 其后的历史版本只读，当前操作在新版本线上继续。
	rolledBackTo string
	failCounts   map[string]int
}

func newStore() *store {
	return &store{
		contents:   map[string][]Content{},
		drafts:     map[string]*Draft{},
		previews:   map[string][]PreviewResult{},
		failCounts: map[string]int{},
	}
}

func (s *store) currentContent(recordID string) (Content, bool) {
	versions := s.contents[recordID]
	if len(versions) == 0 {
		return Content{}, false
	}
	return versions[len(versions)-1], true
}
