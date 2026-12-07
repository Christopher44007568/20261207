package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"

	"readingmarker/internal/document"
	"readingmarker/internal/marker"
	"readingmarker/internal/sim"
)

type cliReport struct {
	APIVersion     string                 `json:"apiVersion"`
	CheckpointID   string                 `json:"checkpointId"`
	RollbackID     string                 `json:"rollbackId"`
	InitialRun     *marker.Run            `json:"initialRun"`
	InitialSuccess []*marker.BranchResult `json:"initialSuccessBranches"`
	InitialFailed  []*marker.BranchResult `json:"initialFailedBranches"`
	RetryRun       *marker.Run            `json:"retryRun,omitempty"`
	RetrySuccess   []*marker.BranchResult `json:"retrySuccessBranches,omitempty"`
	RetryFailed    []*marker.BranchResult `json:"retryFailedBranches,omitempty"`
}

func main() {
	jsonOutput := flag.Bool("json", false, "输出 JSON 报告")
	noRetry := flag.Bool("no-retry", false, "只运行首轮，不补做失败分支")
	flag.Parse()

	doc := document.SeedDocument()
	store := marker.NewStore(doc)
	marker.LoadSeed(store)

	checkpoint, err := store.CreateCheckpoint("CLI 旧检查点")
	must(err)
	_, err = store.SetMark("p-ch1-01", marker.StatusReview, marker.ManualSource("cli-demo", "CLI 临时改动"), "回退前的临时标记")
	must(err)
	rollback, _, err := store.RollbackCheckpoint(checkpoint.ID)
	must(err)

	initial := sim.Dispatch(doc, sim.DefaultBranches(), sim.Options{})
	savedInitial, err := store.SaveRun(initial)
	must(err)
	initialApplied, err := store.ApplyRun(savedInitial.ID)
	must(err)
	initialSuccess, initialFailed := marker.RunSummary(initialApplied)

	report := cliReport{
		APIVersion:     "readingmarker.sim.cli.v1",
		CheckpointID:   checkpoint.ID,
		RollbackID:     rollback.ID,
		InitialRun:     initialApplied,
		InitialSuccess: initialSuccess,
		InitialFailed:  initialFailed,
	}

	if !*noRetry {
		retryTasks := sim.RetryTasks(initialApplied)
		retry := sim.Dispatch(doc, retryTasks, sim.Options{Attempt: 2})
		retry.Kind = "retry"
		retry.ParentID = initialApplied.ID
		retry.RetriedBranchIDs = marker.FailedBranchIDs(initialApplied)
		savedRetry, err := store.SaveRun(retry)
		must(err)
		retryApplied, err := store.ApplyRun(savedRetry.ID)
		must(err)
		retrySuccess, retryFailed := marker.RunSummary(retryApplied)
		report.RetryRun = retryApplied
		report.RetrySuccess = retrySuccess
		report.RetryFailed = retryFailed
	}

	if *jsonOutput {
		encoder := json.NewEncoder(os.Stdout)
		encoder.SetIndent("", "  ")
		must(encoder.Encode(report))
		return
	}
	printTextReport(report)
}

func printTextReport(report cliReport) {
	fmt.Println("阅读完成度标记并发数据模拟器")
	fmt.Printf("检查点 %s 已回退，回退记录 %s\n", report.CheckpointID, report.RollbackID)
	fmt.Printf("首轮运行 %s：成功分支 %d，失败分支 %d，差异行 %d\n",
		report.InitialRun.ID, len(report.InitialSuccess), len(report.InitialFailed), len(report.InitialRun.Differences))
	printBranchClass("成功分支（独立结果）", report.InitialSuccess)
	printBranchClass("失败分支（独立结果）", report.InitialFailed)
	fmt.Println("跨分支差异定位：")
	for _, difference := range report.InitialRun.Differences {
		values := ""
		for index, value := range difference.Values {
			if index > 0 {
				values += " / "
			}
			values += value.BranchID + "=" + string(value.Status)
		}
		fmt.Printf("  %s [%s] %s\n", difference.ParagraphID, difference.ChapterID, values)
	}
	if report.RetryRun != nil {
		fmt.Printf("\n重试运行 %s：只补做 %v\n", report.RetryRun.ID, report.RetryRun.RetriedBranchIDs)
		printBranchClass("重试成功分支", report.RetrySuccess)
		printBranchClass("重试失败分支", report.RetryFailed)
	}
}

func printBranchClass(title string, branches []*marker.BranchResult) {
	fmt.Println(title + "：")
	if len(branches) == 0 {
		fmt.Println("  无分支")
		return
	}
	for _, branch := range branches {
		if branch.State == "failed" {
			fmt.Printf("  - %s %s：%s %s\n", branch.BranchID, branch.Name, branch.ErrorCode, branch.ErrorMessage)
			continue
		}
		fmt.Printf("  - %s %s：%d 条标记，备注 %s\n", branch.BranchID, branch.Name, len(branch.Items), branch.Name)
	}
}

func must(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
