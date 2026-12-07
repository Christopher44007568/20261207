// Package stub 是“键盘数据标注器”的本地联调接口桩。
// 它只在内存中记录假的提交结果，并按可配置策略返回失败响应，
// 绝不触发任何真实提交。
package stub

import (
	"fmt"
	"hash/fnv"
	"slices"
)

// Mode 是桩的故障策略。
type Mode string

const (
	// ModeMixed 默认策略：少量样本持续失败、一批样本首次失败（续跑可恢复），其余成功。
	ModeMixed Mode = "mixed"
	// ModeFailAll 所有提交都返回失败，用于演练全失败路径。
	ModeFailAll Mode = "fail-all"
	// ModeOKAll 所有提交都成功，用于演练续跑后全部恢复。
	ModeOKAll Mode = "ok-all"
	// ModeCustom 只有 FailIDs 中的样本失败。
	ModeCustom Mode = "custom"
)

// Config 控制桩的故障注入与并发行为。
type Config struct {
	Mode        Mode     `json:"mode"`
	FailIDs     []string `json:"failIds,omitempty"`
	FlakyEvery  int      `json:"flakyEvery"`
	HardEvery   int      `json:"hardEvery"`
	LatencyMS   int      `json:"latencyMs"`
	Concurrency int      `json:"concurrency"`
}

// DefaultConfig 返回开箱即用的混合故障配置。
func DefaultConfig() Config {
	return Config{
		Mode:        ModeMixed,
		FlakyEvery:  5,
		HardEvery:   11,
		LatencyMS:   90,
		Concurrency: 4,
	}
}

// Normalize 填充缺省值并校验模式；返回规范化后的配置。
func (c Config) Normalize() (Config, error) {
	if c.Mode == "" {
		c.Mode = ModeMixed
	}
	switch c.Mode {
	case ModeMixed, ModeFailAll, ModeOKAll, ModeCustom:
	default:
		return c, fmt.Errorf("未知桩策略 %q", c.Mode)
	}
	if c.FlakyEvery <= 0 {
		c.FlakyEvery = 5
	}
	if c.HardEvery <= 0 {
		c.HardEvery = 11
	}
	if c.Concurrency <= 0 {
		c.Concurrency = 4
	}
	if c.LatencyMS < 0 {
		c.LatencyMS = 0
	}
	return c, nil
}

// 失败错误码，前端据此分类展示。
const (
	CodeStubFailAll    = "STUB_FAIL_ALL"
	CodeStubCustom     = "STUB_CUSTOM_FAILURE"
	CodeStubTransient  = "STUB_TRANSIENT_FAILURE"
	CodeStubPersistent = "STUB_PERSISTENT_FAILURE"
	CodeInvalidLabel   = "INVALID_LABEL"
	CodeInvalidRequest = "INVALID_REQUEST"
)

func stableHash(s string) uint32 {
	h := fnv.New32a()
	_, _ = h.Write([]byte(s))
	return h.Sum32()
}

// decision 描述一次提交的桩裁决。Attempt 是该样本的第几次处理（同一 opId 重放不计次）。
type decision struct {
	fail    bool
	code    string
	message string
}

func decide(cfg Config, sampleID string, attempt int) decision {
	switch cfg.Mode {
	case ModeFailAll:
		return decision{true, CodeStubFailAll, "接口桩：策略为全部失败（本地联调，未触发真实提交）"}
	case ModeOKAll:
		return decision{}
	case ModeCustom:
		if slices.Contains(cfg.FailIDs, sampleID) {
			return decision{true, CodeStubCustom, "接口桩：该样本位于自定义故障列表中"}
		}
		return decision{}
	case ModeMixed:
		h := stableHash(sampleID)
		if h%uint32(cfg.HardEvery) == 0 {
			return decision{true, CodeStubPersistent, "接口桩：该样本被注入为持续失败，更换桩策略或调整故障列表后可续跑"}
		}
		if h%uint32(cfg.FlakyEvery) == 0 && attempt == 1 {
			return decision{true, CodeStubTransient, "接口桩：模拟首次提交瞬时失败，续跑复用已完成结果后重试即可"}
		}
		return decision{}
	default:
		return decision{true, CodeInvalidRequest, "接口桩：未知策略"}
	}
}
