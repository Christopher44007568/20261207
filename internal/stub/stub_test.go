package stub

import (
	"testing"

	"keyannot/internal/dataset"
)

func testStore(t *testing.T, mode Mode) *Store {
	t.Helper()
	cfg := DefaultConfig()
	cfg.LatencyMS = 0
	cfg.Mode = mode
	return NewStore(cfg)
}

func TestMixedPolicyProducesBothOutcomesAndTransientRecovery(t *testing.T) {
	store := testStore(t, ModeMixed)
	samples := dataset.Samples()

	success, failed := 0, 0
	var transientID string
	for i, sample := range samples {
		out := store.Process(SubmitRequest{
			OpID:     "op-first-" + sample.ID,
			SampleID: sample.ID,
			LabelID:  dataset.Labels()[i%len(dataset.Labels())].ID,
			Revision: 1,
		})
		if out.Status == "success" {
			success++
		} else {
			failed++
			if out.Code == CodeStubTransient && transientID == "" {
				transientID = sample.ID
			}
		}
	}
	if success == 0 || failed == 0 {
		t.Fatalf("混合策略应同时产生成功与失败：success=%d failed=%d", success, failed)
	}

	if transientID != "" {
		again := store.Process(SubmitRequest{
			OpID:     "op-retry-" + transientID,
			SampleID: transientID,
			LabelID:  "defect",
			Revision: 2,
		})
		if again.Status != "success" {
			t.Fatalf("瞬时失败续跑应成功， got %s/%s", again.Status, again.Code)
		}
		if again.Attempt != 2 {
			t.Fatalf("同一原貌样本第二次处理 Attempt 应为 2， got %d", again.Attempt)
		}
	}
}

func TestSameOpIDReplayReusesResult(t *testing.T) {
	store := testStore(t, ModeFailAll)
	req := SubmitRequest{OpID: "op-idem-1", SampleID: "kb-0001", LabelID: "defect", Revision: 1}
	first := store.Process(req)
	if first.Status != "failed" || first.Code != CodeStubFailAll {
		t.Fatalf("首次应为全失败策略结果， got %+v", first)
	}
	second := store.Process(req)
	if !second.Reused {
		t.Fatal("相同 OpID 重放必须标记 Reused")
	}
	if second.Status != first.Status || second.Code != first.Code {
		t.Fatal("重放必须返回原结果")
	}
	if len(store.Accepted()) != 0 {
		t.Fatal("失败提交不应进入 accepted 记录")
	}
}

func TestFailAllAndCustomPolicy(t *testing.T) {
	store := testStore(t, ModeFailAll)
	out := store.Process(SubmitRequest{OpID: "o1", SampleID: "kb-0002", LabelID: "feature"})
	if out.Status != "failed" || out.Code != CodeStubFailAll {
		t.Fatalf("fail-all 裁决错误：%+v", out)
	}

	if _, err := store.UpdateConfig(Config{Mode: ModeCustom, FailIDs: []string{"kb-0003"}, LatencyMS: 0}); err != nil {
		t.Fatal(err)
	}
	customFail := store.Process(SubmitRequest{OpID: "o2", SampleID: "kb-0003", LabelID: "feature"})
	if customFail.Code != CodeStubCustom {
		t.Fatalf("自定义故障列表应失败， got %+v", customFail)
	}
	customOK := store.Process(SubmitRequest{OpID: "o3", SampleID: "kb-0004", LabelID: "feature"})
	if customOK.Status != "success" {
		t.Fatalf("不在故障列表应成功， got %+v", customOK)
	}

	if _, err := store.UpdateConfig(Config{Mode: "weird"}); err == nil {
		t.Fatal("未知策略应报错")
	}
}

func TestInvalidLabelFails(t *testing.T) {
	store := testStore(t, ModeOKAll)
	out := store.Process(SubmitRequest{OpID: "o-bad", SampleID: "kb-0001", LabelID: "not-a-label"})
	if out.Status != "failed" || out.Code != CodeInvalidLabel {
		t.Fatalf("非法标签应失败， got %+v", out)
	}
}

func TestProcessBatchPreservesOrderAndBuckets(t *testing.T) {
	store := testStore(t, ModeMixed)
	items := make([]SubmitRequest, 0, 24)
	for _, sample := range dataset.Samples() {
		items = append(items, SubmitRequest{
			OpID:     "batch-" + sample.ID,
			RunID:    "run-test",
			SampleID: sample.ID,
			LabelID:  "defect",
		})
	}
	result := store.ProcessBatch(BatchRequest{RunID: "run-test", Items: items})
	if len(result.Results) != len(items) {
		t.Fatalf("结果数量应与请求一致：%d vs %d", len(result.Results), len(items))
	}
	for i, out := range result.Results {
		if out.SampleID != items[i].SampleID {
			t.Fatalf("结果必须按请求顺序对齐：位置 %d 期望 %s 得到 %s", i, items[i].SampleID, out.SampleID)
		}
		if !out.Stub {
			t.Fatal("所有结果必须标记为 stub")
		}
	}
	if result.Summary.Total != 24 || result.Summary.Success+result.Summary.Failed != 24 {
		t.Fatalf("汇总计数错误：%+v", result.Summary)
	}
}

func TestResetClearsState(t *testing.T) {
	store := testStore(t, ModeOKAll)
	store.Process(SubmitRequest{OpID: "o", SampleID: "kb-0001", LabelID: "defect"})
	if len(store.Accepted()) != 1 {
		t.Fatal("应有 1 条 accepted")
	}
	store.Reset()
	if len(store.Accepted()) != 0 {
		t.Fatal("Reset 后 accepted 应清空")
	}
}
