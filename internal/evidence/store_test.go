package evidence

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSaveListGetAndCleanPreserves(t *testing.T) {
	dir := t.TempDir()
	st, err := New(dir)
	if err != nil {
		t.Fatalf("New: %v", err)
	}

	bundle := &Bundle{
		RunID:     "lr-test-1",
		CreatedAt: time.Now().UTC(),
		Mode:      "single",
		Items: []ItemRecord{{
			ScenarioID: "font-replacement",
			Title:      "字体替换",
			Result:     []byte(`{"verdict":"fail","summary":{"moved":4,"hidden":2}}`),
		}},
	}
	metas := []Meta{{
		RunID: "lr-test-1", ScenarioID: "font-replacement", Title: "字体替换",
		Status: "result", Verdict: "fail", Moved: 4, Hidden: 2,
	}}
	if err := st.SaveBundle(bundle, metas); err != nil {
		t.Fatalf("SaveBundle: %v", err)
	}

	list, err := st.List("font-replacement")
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 1 || list[0].RunID != "lr-test-1" || list[0].Moved != 4 {
		t.Fatalf("索引内容错误: %+v", list)
	}
	if all, err := st.List(""); err != nil || len(all) != 1 {
		t.Fatalf("全量 List 错误: all=%+v err=%v", all, err)
	}

	got, err := st.Get("lr-test-1")
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if len(got.Items) != 1 || got.Items[0].ScenarioID != "font-replacement" {
		t.Fatalf("证据包内容错误: %+v", got.Items)
	}
	if _, err := os.Stat(filepath.Join(dir, "runs", "lr-test-1.json")); err != nil {
		t.Fatalf("run 文件未落盘: %v", err)
	}

	// 清理场景：只记录清理动作，历史证据必须保留。
	preserved, rec, err := st.CleanScenario("font-replacement")
	if err != nil {
		t.Fatalf("CleanScenario: %v", err)
	}
	if preserved != 1 || rec.PreservedEvidence != 1 {
		t.Fatalf("清理后保留证据数应为 1，得到 %d / %+v", preserved, rec)
	}
	if _, err := st.Get("lr-test-1"); err != nil {
		t.Fatalf("清理场景后历史证据被删除: %v", err)
	}
	if list, _ := st.List("font-replacement"); len(list) != 1 {
		t.Fatalf("清理后索引应仍有 1 条，得到 %d", len(list))
	}
	if _, err := os.Stat(filepath.Join(dir, "cleanup.jsonl")); err != nil {
		t.Fatalf("清理动作未记录: %v", err)
	}
}

func TestNewCreatesDirectory(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "nested", "evidence")
	st, err := New(dir)
	if err != nil {
		t.Fatalf("New 应创建目录: %v", err)
	}
	if info, err := os.Stat(st.Dir()); err != nil || !info.IsDir() {
		t.Fatalf("证据目录不存在: %v", err)
	}
}
