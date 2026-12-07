package simulator

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"sync"
	"time"
)

type Outcome string

const (
	OutcomeGranted     Outcome = "granted"
	OutcomeDenied      Outcome = "denied"
	OutcomeTimeout     Outcome = "timeout"
	OutcomeError       Outcome = "error"
	OutcomeUnsupported Outcome = "unsupported"
)

type FailureBranch struct {
	Code        string `json:"code"`
	LikelyCause string `json:"likelyCause"`
	NextCheck   string `json:"nextCheck"`
	Probe       string `json:"probe"`
}

type Simulation struct {
	ID              string          `json:"id"`
	PageID          string          `json:"pageId"`
	PageURL         string          `json:"pageUrl"`
	Capability      string          `json:"capability"`
	Outcome         Outcome         `json:"outcome"`
	Status          string          `json:"status"`
	Completed       bool            `json:"completed"`
	TimedOut        bool            `json:"timedOut"`
	Undoable        bool            `json:"undoable"`
	Reason          string          `json:"reason,omitempty"`
	CreatedAt       time.Time       `json:"createdAt"`
	FinishesAt      time.Time       `json:"finishesAt"`
	CompletedAt     *time.Time      `json:"completedAt,omitempty"`
	FailureBranches []FailureBranch `json:"failureBranches,omitempty"`
}

type StartRequest struct {
	PageID     string  `json:"pageId"`
	PageURL    string  `json:"pageUrl"`
	Capability string  `json:"capability"`
	Outcome    Outcome `json:"outcome"`
	DelayMS    int     `json:"delayMs"`
}

type Store struct {
	mu          sync.Mutex
	simulations map[string]*Simulation
	now         func() time.Time
}

func NewStore() *Store {
	return &Store{
		simulations: make(map[string]*Simulation),
		now:         time.Now,
	}
}

var validCapabilities = map[string]bool{
	"clipboard":     true,
	"notifications": true,
	"fullscreen":    true,
	"orientation":   true,
}

var validOutcomes = map[Outcome]bool{
	OutcomeGranted:     true,
	OutcomeDenied:      true,
	OutcomeTimeout:     true,
	OutcomeError:       true,
	OutcomeUnsupported: true,
}

func (s *Store) Start(req StartRequest) (Simulation, error) {
	if req.PageID == "" {
		return Simulation{}, errors.New("pageId is required")
	}
	if !validCapabilities[req.Capability] {
		return Simulation{}, fmt.Errorf("unknown capability %q", req.Capability)
	}
	if !validOutcomes[req.Outcome] {
		return Simulation{}, fmt.Errorf("unknown outcome %q", req.Outcome)
	}
	if req.DelayMS <= 0 {
		req.DelayMS = 1200
	}
	if req.DelayMS > 30000 {
		return Simulation{}, errors.New("delayMs must be <= 30000")
	}

	id, err := newID()
	if err != nil {
		return Simulation{}, err
	}
	now := s.now()
	sim := &Simulation{
		ID:         id,
		PageID:     req.PageID,
		PageURL:    req.PageURL,
		Capability: req.Capability,
		Outcome:    req.Outcome,
		Status:     "pending",
		Undoable:   true,
		CreatedAt:  now,
		FinishesAt: now.Add(time.Duration(req.DelayMS) * time.Millisecond),
	}
	if req.Outcome == OutcomeTimeout {
		sim.FailureBranches = FailureBranches(req.Capability)
	}

	s.mu.Lock()
	s.simulations[id] = sim
	s.mu.Unlock()
	return sim.clone(), nil
}

func (s *Store) Get(id string) (Simulation, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sim, ok := s.simulations[id]
	if !ok {
		return Simulation{}, false
	}
	s.advance(sim)
	return sim.clone(), true
}

func (s *Store) Cancel(id string) (Simulation, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sim, ok := s.simulations[id]
	if !ok {
		return Simulation{}, false
	}
	if !sim.Completed {
		now := s.now()
		sim.Completed = true
		sim.CompletedAt = &now
		sim.Undoable = false
		sim.Reason = "申请已撤销"
	}
	return sim.clone(), true
}

func (s *Store) advance(sim *Simulation) {
	if sim.Completed || s.now().Before(sim.FinishesAt) {
		return
	}
	now := s.now()
	sim.Completed = true
	sim.CompletedAt = &now
	switch sim.Outcome {
	case OutcomeGranted:
		sim.Status = "available"
		sim.Undoable = false
		sim.Reason = "浏览器已确认授权"
	case OutcomeDenied:
		sim.Status = "denied"
		sim.Undoable = false
		sim.Reason = "浏览器拒绝了申请"
	case OutcomeError:
		sim.Status = "denied"
		sim.Undoable = false
		sim.Reason = "申请执行失败"
	case OutcomeUnsupported:
		sim.Status = "denied"
		sim.Undoable = false
		sim.Reason = "当前浏览器不支持该能力"
	case OutcomeTimeout:
		sim.Status = "pending"
		sim.TimedOut = true
		sim.Undoable = true
		sim.Reason = "等待浏览器确认超时，申请仍可撤销"
	}
}

func (sim *Simulation) clone() Simulation {
	out := *sim
	if sim.CompletedAt != nil {
		t := *sim.CompletedAt
		out.CompletedAt = &t
	}
	out.FailureBranches = append([]FailureBranch(nil), sim.FailureBranches...)
	return out
}

func FailureBranches(capability string) []FailureBranch {
	return []FailureBranch{
		{
			Code:        "prompt_not_rendered",
			LikelyCause: "浏览器提示未渲染，通常发生在非用户手势、iframe 权限策略或页面失去焦点时。",
			NextCheck:   "确认申请由点击事件直接触发，并检查 Permissions-Policy 与 iframe allow 属性。",
			Probe:       "document.hasFocus() && navigator.userActivation.isActive",
		},
		{
			Code:        "identity_changed",
			LikelyCause: fmt.Sprintf("%s 申请返回前页面身份已变化，结果被页面身份守卫丢弃。", capability),
			NextCheck:   "比对请求流水中的 pageId 与当前页面的 pageId。",
			Probe:       "guide.pageIdentity.id === transaction.pageId",
		},
		{
			Code:        "permission_event_missed",
			LikelyCause: "能力已变化，但 PermissionStatus.onchange 或 fullscreenchange 未触发。",
			NextCheck:   "主动调用对应 detect 探针，并确认监听器挂载在未结束的事务上。",
			Probe:       "navigator.permissions.query({name})",
		},
		{
			Code:        "listener_leak",
			LikelyCause: "上一事务结束后监听器未回收，导致重复订阅或状态反复更新。",
			NextCheck:   "检查 transaction.dispose() 后 activeListeners 是否为 0。",
			Probe:       "transaction.listenerCount === 0",
		},
		{
			Code:        "simulator_budget",
			LikelyCause: "模拟器延迟超过前端等待预算，超时分支被提前判定。",
			NextCheck:   "核对 GET 响应中的 finishesAt、前端 timeoutMs 与轮询间隔。",
			Probe:       "finishesAt - receivedAt < timeoutMs",
		},
	}
}

func newID() (string, error) {
	buf := make([]byte, 12)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return "sim_" + hex.EncodeToString(buf), nil
}
