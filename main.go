package main

import (
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// Diag 是一条分类诊断：duplicate(重复标签) / invalid_name(不合法命名) / version_conflict(版本冲突)
type Diag struct {
	Category string `json:"category"`
	Code     string `json:"code"`
	Message  string `json:"message"`
}

type Version struct {
	Version      string `json:"version"`
	Hash         string `json:"hash"`
	Source       string `json:"source"`
	Status       string `json:"status"` // active | unloaded | error
	Instances    int    `json:"instances"`
	RecordID     string `json:"recordId"`
	RegisteredAt string `json:"registeredAt"`
}

type Element struct {
	Name     string     `json:"name"`
	Versions []*Version `json:"versions"`
}

// Checkpoint 取消注册任务时保留的差异来源与未处理位置
type Checkpoint struct {
	Processed   int      `json:"processed"`
	Total       int      `json:"total"`
	Remaining   []string `json:"remaining"`
	DiffSource  string   `json:"diffSource"`
	CancelledAt string   `json:"cancelledAt"`
}

type Task struct {
	ID         string      `json:"id"`
	RecordID   string      `json:"recordId"`
	Name       string      `json:"name"`
	Version    string      `json:"version"`
	Source     string      `json:"source"`
	Force      bool        `json:"force"`
	Steps      []string    `json:"steps"`
	Processed  int         `json:"processed"`
	Status     string      `json:"status"` // running | applied | late_duplicate | cancelled | failed
	Checkpoint *Checkpoint `json:"checkpoint,omitempty"`
	cancel     chan struct{}
}

type Store struct {
	mu       sync.Mutex
	elements map[string]*Element
	tasks    map[string]*Task
	applied  map[string]string // recordID -> taskID，同一业务记录幂等
	events   []string
	seq      int
}

func newStore() *Store {
	return &Store{
		elements: map[string]*Element{},
		tasks:    map[string]*Task{},
		applied:  map[string]string{},
	}
}

var reservedNames = map[string]bool{
	"annotation-xml": true, "color-profile": true, "font-face": true,
	"font-face-src": true, "font-face-uri": true, "font-face-format": true,
	"font-face-name": true, "missing-glyph": true,
}

var pcenRe = regexp.MustCompile(`^[a-z](?:[.0-9_a-z-]|-)*-(?:[.0-9_a-z-]|-)*$`)

func hashSource(src string) string {
	sum := sha1.Sum([]byte(src))
	return hex.EncodeToString(sum[:])[:10]
}

// validateName 只产出 invalid_name 类诊断
func validateName(name string) []Diag {
	var diags []Diag
	add := func(code, msg string) {
		diags = append(diags, Diag{Category: "invalid_name", Code: code, Message: msg})
	}
	if name == "" {
		add("EMPTY_NAME", "标签名不能为空")
		return diags
	}
	if name != strings.ToLower(name) {
		add("UPPERCASE", "标签名必须全部小写")
	}
	if !strings.Contains(name, "-") {
		add("NO_HYPHEN", "自定义元素标签名必须包含连字符 '-'")
	}
	if !pcenRe.MatchString(name) {
		add("BAD_CHARS", "标签名须以小写字母开头，仅含小写字母、数字、'.'、'_'、'-'")
	}
	if reservedNames[name] {
		add("RESERVED", "该名称是规范保留标签名，不能注册")
	}
	return diags
}

var registerSteps = []string{"parse", "validate", "diff", "apply", "publish"}

// runTask 异步推进注册环节；取消时落检查点，完成时幂等应用
func (s *Store) runTask(t *Task) {
	for i := t.Processed; i < len(t.Steps); i++ {
		select {
		case <-t.cancel:
			s.mu.Lock()
			t.Status = "cancelled"
			t.Checkpoint = &Checkpoint{
				Processed:   i,
				Total:       len(t.Steps),
				Remaining:   append([]string{}, t.Steps[i:]...),
				DiffSource:  t.Source,
				CancelledAt: time.Now().Format(time.RFC3339),
			}
			s.logf("任务 %s 已取消：保留差异来源与未处理位置 %d/%d（剩余 %v）",
				t.ID, i, len(t.Steps), t.Steps[i:])
			s.mu.Unlock()
			return
		case <-time.After(400 * time.Millisecond):
			s.mu.Lock()
			t.Processed = i + 1
			s.mu.Unlock()
		}
	}
	s.applyTask(t)
}

// applyTask 应用注册结果；同一业务记录只产生一份元素定义
func (s *Store) applyTask(t *Task) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if prev, ok := s.applied[t.RecordID]; ok {
		t.Status = "late_duplicate"
		s.logf("迟到结果去重：业务记录 %s 已由任务 %s 应用，任务 %s 的迟到结果被丢弃",
			t.RecordID, prev, t.ID)
		return
	}

	hash := hashSource(t.Source)
	for _, d := range s.diagnoseLocked(t.Name, t.Version, hash) {
		t.Status = "failed"
		s.logf("任务 %s 应用失败：[%s] %s", t.ID, d.Category, d.Message)
		return
	}

	el := s.elements[t.Name]
	if el == nil {
		el = &Element{Name: t.Name}
		s.elements[t.Name] = el
	}
	if t.Force {
		for _, v := range el.Versions {
			if v.Status == "active" && v.Instances > 0 {
				t.Status = "failed"
				s.logf("任务 %s 失败：<%s> 仍有 %d 个页面实例，已挂载元素不能强制替换",
					t.ID, t.Name, v.Instances)
				return
			}
		}
		for _, v := range el.Versions {
			if v.Status == "active" {
				v.Status = "unloaded"
			}
		}
		s.logf("任务 %s：强制替换 <%s>，旧版本已卸载", t.ID, t.Name)
	}

	el.Versions = append(el.Versions, &Version{
		Version:      t.Version,
		Hash:         hash,
		Source:       t.Source,
		Status:       "active",
		RecordID:     t.RecordID,
		RegisteredAt: time.Now().Format(time.RFC3339),
	})
	s.applied[t.RecordID] = t.ID
	t.Status = "applied"
	s.logf("任务 %s：<%s>@%s 注册成功（记录 %s）", t.ID, t.Name, t.Version, t.RecordID)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

type registerReq struct {
	Name     string `json:"name"`
	Version  string `json:"version"`
	Source   string `json:"source"`
	RecordID string `json:"recordId"`
	Force    bool   `json:"force"`
}

func (s *Store) handleState(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	names := make([]string, 0, len(s.elements))
	for n := range s.elements {
		names = append(names, n)
	}
	sort.Strings(names)
	elements := make([]*Element, 0, len(names))
	for _, n := range names {
		elements = append(elements, s.elements[n])
	}
	tasks := make([]*Task, 0, len(s.tasks))
	for _, t := range s.tasks {
		tasks = append(tasks, t)
	}
	sort.Slice(tasks, func(i, j int) bool { return tasks[i].ID < tasks[j].ID })
	writeJSON(w, http.StatusOK, map[string]any{
		"elements": elements, "tasks": tasks, "events": s.events,
	})
}

func (s *Store) handleValidate(w http.ResponseWriter, r *http.Request) {
	var req registerReq
	_ = json.NewDecoder(r.Body).Decode(&req)
	s.mu.Lock()
	diags := s.diagnoseLocked(req.Name, req.Version, hashSource(req.Source))
	s.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"ok": len(diags) == 0, "diagnostics": diags})
}

// handleRegister 同步校验并返回失败响应（供页面比对），通过后进入异步注册环节
func (s *Store) handleRegister(w http.ResponseWriter, r *http.Request) {
	var req registerReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "code": "BAD_REQUEST"})
		return
	}
	if req.RecordID == "" {
		req.RecordID = fmt.Sprintf("rec-%d", time.Now().UnixNano())
	}
	hash := hashSource(req.Source)

	s.mu.Lock()
	diags := s.diagnoseLocked(req.Name, req.Version, hash)
	for _, d := range diags {
		if d.Category == "invalid_name" {
			s.logf("注册被拒绝：[%s] %s", d.Category, d.Message)
			s.mu.Unlock()
			writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
				"ok": false, "code": "INVALID_NAME", "failures": diags,
			})
			return
		}
	}
	for _, d := range diags {
		if d.Category == "duplicate" {
			s.logf("注册被拒绝：[%s] %s", d.Category, d.Message)
			s.mu.Unlock()
			writeJSON(w, http.StatusConflict, map[string]any{
				"ok": false, "code": "DUPLICATE_TAG", "failures": diags,
			})
			return
		}
		if d.Category == "version_conflict" {
			s.logf("注册被拒绝：[%s] %s", d.Category, d.Message)
			s.mu.Unlock()
			writeJSON(w, http.StatusConflict, map[string]any{
				"ok": false, "code": "VERSION_CONFLICT", "failures": diags,
			})
			return
		}
	}
	if req.Force {
		if el := s.elements[req.Name]; el != nil {
			for _, v := range el.Versions {
				if v.Status == "active" && v.Instances > 0 {
					s.logf("强制替换被拒绝：<%s> 仍被 %d 个页面实例引用", req.Name, v.Instances)
					s.mu.Unlock()
					writeJSON(w, http.StatusConflict, map[string]any{
						"ok": false, "code": "IN_USE",
						"failures": []Diag{{Category: "in_use", Code: "IN_USE",
							Message: "已挂载元素被页面实例引用，不能强制替换；可重新注册生成新版本"}},
					})
					return
				}
			}
		}
	}
	s.seq++
	t := &Task{
		ID: fmt.Sprintf("task-%d", s.seq), RecordID: req.RecordID,
		Name: req.Name, Version: req.Version, Source: req.Source, Force: req.Force,
		Steps: append([]string{}, registerSteps...), Status: "running",
		cancel: make(chan struct{}),
	}
	s.tasks[t.ID] = t
	s.logf("任务 %s 进入注册环节：<%s>@%s（记录 %s）", t.ID, t.Name, t.Version, t.RecordID)
	s.mu.Unlock()

	go s.runTask(t)
	writeJSON(w, http.StatusAccepted, map[string]any{"ok": true, "taskId": t.ID, "recordId": t.RecordID})
}

func (s *Store) handleTaskCancel(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	s.mu.Lock()
	t, ok := s.tasks[id]
	s.mu.Unlock()
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "code": "NO_TASK"})
		return
	}
	if t.Status == "running" {
		close(t.cancel)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// handleTaskResume 从检查点继续，仍受同一业务记录幂等约束
func (s *Store) handleTaskResume(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	s.mu.Lock()
	t, ok := s.tasks[id]
	if !ok || t.Status != "cancelled" || t.Checkpoint == nil {
		s.mu.Unlock()
		writeJSON(w, http.StatusConflict, map[string]any{"ok": false, "code": "NOT_RESUMABLE"})
		return
	}
	t.Status = "running"
	t.cancel = make(chan struct{})
	s.logf("任务 %s 从检查点恢复：已处理 %d/%d，剩余 %v",
		t.ID, t.Checkpoint.Processed, t.Checkpoint.Total, t.Checkpoint.Remaining)
	s.mu.Unlock()
	go s.runTask(t)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// handleUnload 卸载未使用版本；有实例引用时拒绝
func (s *Store) handleUnload(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	var req struct {
		Version string `json:"version"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	s.mu.Lock()
	defer s.mu.Unlock()
	el, ok := s.elements[name]
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "code": "NO_ELEMENT"})
		return
	}
	for _, v := range el.Versions {
		if v.Version != req.Version || v.Status != "active" {
			continue
		}
		if v.Instances > 0 {
			s.logf("卸载被拒绝：<%s>@%s 仍有 %d 个实例", name, v.Version, v.Instances)
			writeJSON(w, http.StatusConflict, map[string]any{
				"ok": false, "code": "IN_USE",
				"failures": []Diag{{Category: "in_use", Code: "IN_USE",
					Message: fmt.Sprintf("该版本仍被 %d 个页面实例引用，确认没有实例后才能卸载", v.Instances)}},
			})
			return
		}
		v.Status = "unloaded"
		s.logf("<%s>@%s 已卸载（无实例引用）", name, v.Version)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}
	writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "code": "NO_VERSION"})
}

// handleInstances 模拟页面实例挂载 / 卸载
func (s *Store) handleInstances(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	var req struct {
		Version string `json:"version"`
		Delta   int    `json:"delta"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	s.mu.Lock()
	defer s.mu.Unlock()
	el, ok := s.elements[name]
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "code": "NO_ELEMENT"})
		return
	}
	for _, v := range el.Versions {
		if v.Version == req.Version && v.Status == "active" {
			v.Instances += req.Delta
			if v.Instances < 0 {
				v.Instances = 0
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "instances": v.Instances})
			return
		}
	}
	writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "code": "NO_VERSION"})
}

// handleCleanup 清理错误 / 已卸载定义，其余组件继续运行
func (s *Store) handleCleanup(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	removed := 0
	for name, el := range s.elements {
		kept := el.Versions[:0]
		for _, v := range el.Versions {
			if v.Status == "error" || v.Status == "unloaded" {
				removed++
				continue
			}
			kept = append(kept, v)
		}
		el.Versions = kept
		if len(el.Versions) == 0 {
			delete(s.elements, name)
		}
	}
	active := 0
	for _, el := range s.elements {
		active += len(el.Versions)
	}
	s.logf("错误定义清理完成：移除 %d 个，其余 %d 个组件版本继续运行", removed, active)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "removed": removed, "remaining": active})
}

func main() {
	s := newStore()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/state", s.handleState)
	mux.HandleFunc("POST /api/validate", s.handleValidate)
	mux.HandleFunc("POST /api/register", s.handleRegister)
	mux.HandleFunc("POST /api/tasks/{id}/cancel", s.handleTaskCancel)
	mux.HandleFunc("POST /api/tasks/{id}/resume", s.handleTaskResume)
	mux.HandleFunc("POST /api/elements/{name}/unload", s.handleUnload)
	mux.HandleFunc("POST /api/elements/{name}/instances", s.handleInstances)
	mux.HandleFunc("POST /api/cleanup", s.handleCleanup)
	mux.Handle("/", http.FileServer(http.Dir("web")))

	addr := ":8080"
	log.Printf("元素注册表面板：http://localhost%s", addr)
	log.Fatal(http.ListenAndServe(addr, mux))
}

// diagnoseLocked 分别诊断：不合法命名、重复标签、版本冲突（调用方须持锁）
func (s *Store) diagnoseLocked(name, version, hash string) []Diag {
	diags := validateName(name)
	el, ok := s.elements[name]
	if !ok {
		return diags
	}
	for _, v := range el.Versions {
		if v.Status != "active" || v.Version != version {
			continue
		}
		if v.Hash == hash {
			diags = append(diags, Diag{
				Category: "duplicate", Code: "DUPLICATE_TAG",
				Message: fmt.Sprintf("标签 <%s> 的 %s 版本已存在相同定义（hash %s）", name, version, hash),
			})
		} else {
			diags = append(diags, Diag{
				Category: "version_conflict", Code: "VERSION_CONFLICT",
				Message: fmt.Sprintf("标签 <%s> 的 %s 版本已存在不同定义（现有 %s，新 %s）", name, version, v.Hash, hash),
			})
		}
	}
	return diags
}

func (s *Store) logf(format string, args ...any) {
	s.events = append(s.events, time.Now().Format("15:04:05")+" "+fmt.Sprintf(format, args...))
	if len(s.events) > 200 {
		s.events = s.events[len(s.events)-200:]
	}
}
