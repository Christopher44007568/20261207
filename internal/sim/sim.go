package sim

import (
	"crypto/sha256"
	"encoding/binary"
	"sort"
	"sync"
	"time"

	"readingmarker/internal/document"
	"readingmarker/internal/marker"
)

const APIVersion = "readingmarker.sim.v1"

type Options struct {
	Now         func() time.Time
	Concurrency int
	Attempt     int
}

type branchPlan struct {
	Statuses map[string]marker.Status
	Note     string
}

func DefaultBranches() []marker.BranchTask {
	return []marker.BranchTask{
		{
			ID:           "branch-alpha",
			Name:         "首读分支",
			Mode:         "concurrent-read",
			ParagraphIDs: sharedParagraphs(),
		},
		{
			ID:           "branch-beta",
			Name:         "跳读分支",
			Mode:         "concurrent-skip",
			ParagraphIDs: sharedParagraphs(),
		},
		{
			ID:           "branch-gamma",
			Name:         "复核分支",
			Mode:         "review",
			ParagraphIDs: sharedParagraphs(),
			FailCode:     "SIM_REVIEW_TIMEOUT",
			FailMessage:  "复核分支等待段落指纹结果超时",
		},
		{
			ID:           "branch-delta",
			Name:         "合并分支",
			Mode:         "merge",
			ParagraphIDs: sharedParagraphs(),
			FailCode:     "SIM_MERGE_CONFLICT",
			FailMessage:  "合并分支检测到需要人工处理的并发冲突",
		},
	}
}

func sharedParagraphs() []string {
	return []string{
		"p-ch1-01", "p-ch1-03",
		"p-ch2-01", "p-ch2-02",
		"p-ch3-01",
		"p-ch4-01",
		"p-ch5-01", "p-ch5-02",
	}
}

func RetryTasks(parent *marker.Run) []marker.BranchTask {
	failed := marker.FailedBranchIDs(parent)
	if len(failed) == 0 {
		return nil
	}
	failedSet := make(map[string]struct{}, len(failed))
	for _, id := range failed {
		failedSet[id] = struct{}{}
	}
	result := make([]marker.BranchTask, 0, len(failed))
	for _, task := range DefaultBranches() {
		if _, ok := failedSet[task.ID]; !ok {
			continue
		}
		task.FailCode = ""
		task.FailMessage = ""
		result = append(result, task)
	}
	return result
}

func Dispatch(doc *document.Document, tasks []marker.BranchTask, options Options) *marker.Run {
	if options.Now == nil {
		options.Now = time.Now
	}
	if options.Concurrency <= 0 {
		options.Concurrency = len(tasks)
	}
	if options.Attempt <= 0 {
		options.Attempt = 1
	}
	results := make([]*marker.BranchResult, len(tasks))
	semaphore := make(chan struct{}, options.Concurrency)
	var waitGroup sync.WaitGroup
	for index, task := range tasks {
		waitGroup.Add(1)
		go func(index int, task marker.BranchTask) {
			defer waitGroup.Done()
			semaphore <- struct{}{}
			defer func() { <-semaphore }()
			results[index] = runBranch(doc, task, options)
		}(index, task)
	}
	waitGroup.Wait()

	branchIDs := make([]string, 0, len(tasks))
	for _, task := range tasks {
		branchIDs = append(branchIDs, task.ID)
	}
	run := &marker.Run{
		Kind:      "simulator",
		CreatedAt: options.Now(),
		BranchIDs: branchIDs,
		Results:   results,
	}
	run.Differences = Diff(doc, results)
	return run
}

func runBranch(doc *document.Document, task marker.BranchTask, options Options) *marker.BranchResult {
	started := options.Now()
	result := &marker.BranchResult{
		BranchID:  task.ID,
		Name:      task.Name,
		Attempt:   options.Attempt,
		StartedAt: started,
	}
	if task.FailCode != "" {
		result.State = "failed"
		result.ErrorCode = task.FailCode
		result.ErrorMessage = task.FailMessage
		result.FinishedAt = options.Now()
		return result
	}
	items := make([]marker.BranchItem, 0, len(task.ParagraphIDs))
	for _, paragraphID := range task.ParagraphIDs {
		paragraph, ok := doc.Paragraph(paragraphID)
		if !ok {
			result.State = "failed"
			result.ErrorCode = "SIM_PARAGRAPH_UNKNOWN"
			result.ErrorMessage = "分支引用了不存在的段落 " + paragraphID
			result.FinishedAt = options.Now()
			return result
		}
		status := GenerateStatus(task.ID, paragraph)
		items = append(items, marker.BranchItem{
			ParagraphID: paragraphID,
			Status:      status,
			Note:        NoteFor(task.ID, paragraph),
		})
	}
	result.State = "success"
	result.Items = items
	result.FinishedAt = options.Now()
	return result
}

func GenerateStatus(branchID string, paragraph document.Paragraph) marker.Status {
	plan, ok := branchPlans()[branchID]
	if ok {
		if status, exists := plan.Statuses[paragraph.ID]; exists {
			return status
		}
	}
	hash := globalHash(branchID + "|" + paragraph.ID + "|" + paragraph.Fingerprint)
	statuses := []marker.Status{marker.StatusRead, marker.StatusSkipped, marker.StatusReview}
	return statuses[hash%uint64(len(statuses))]
}

func NoteFor(branchID string, paragraph document.Paragraph) string {
	if plan, ok := branchPlans()[branchID]; ok && plan.Note != "" {
		return plan.Note
	}
	return "模拟器分支 " + branchID + " 的确定性判定"
}

func branchPlans() map[string]branchPlan {
	return map[string]branchPlan{
		"branch-alpha": {
			Note: "首读分支完成内容核对",
			Statuses: map[string]marker.Status{
				"p-ch1-01": marker.StatusRead,
				"p-ch1-03": marker.StatusRead,
				"p-ch2-01": marker.StatusRead,
				"p-ch2-02": marker.StatusRead,
				"p-ch3-01": marker.StatusReview,
				"p-ch4-01": marker.StatusRead,
				"p-ch5-01": marker.StatusReview,
				"p-ch5-02": marker.StatusRead,
			},
		},
		"branch-beta": {
			Note: "跳读分支标记略读段落",
			Statuses: map[string]marker.Status{
				"p-ch1-01": marker.StatusSkipped,
				"p-ch1-03": marker.StatusSkipped,
				"p-ch2-01": marker.StatusRead,
				"p-ch2-02": marker.StatusReview,
				"p-ch3-01": marker.StatusReview,
				"p-ch4-01": marker.StatusSkipped,
				"p-ch5-01": marker.StatusRead,
				"p-ch5-02": marker.StatusReview,
			},
		},
		"branch-gamma": {
			Note: "复核分支要求人工确认",
			Statuses: map[string]marker.Status{
				"p-ch1-01": marker.StatusReview,
				"p-ch1-03": marker.StatusReview,
				"p-ch2-01": marker.StatusReview,
				"p-ch2-02": marker.StatusReview,
				"p-ch3-01": marker.StatusReview,
				"p-ch4-01": marker.StatusReview,
				"p-ch5-01": marker.StatusReview,
				"p-ch5-02": marker.StatusReview,
			},
		},
		"branch-delta": {
			Note: "合并分支保留章节差异",
			Statuses: map[string]marker.Status{
				"p-ch1-01": marker.StatusRead,
				"p-ch1-03": marker.StatusSkipped,
				"p-ch2-01": marker.StatusRead,
				"p-ch2-02": marker.StatusSkipped,
				"p-ch3-01": marker.StatusReview,
				"p-ch4-01": marker.StatusSkipped,
				"p-ch5-01": marker.StatusReview,
				"p-ch5-02": marker.StatusRead,
			},
		},
	}
}

func globalHash(input string) uint64 {
	sum := sha256.Sum256([]byte(input))
	return binary.BigEndian.Uint64(sum[:8])
}

func Diff(doc *document.Document, results []*marker.BranchResult) []marker.Difference {
	byParagraph := make(map[string]*marker.Difference)
	for _, result := range results {
		if result == nil || result.State != "success" {
			continue
		}
		for _, item := range result.Items {
			difference, exists := byParagraph[item.ParagraphID]
			if !exists {
				difference = &marker.Difference{ParagraphID: item.ParagraphID}
				if doc != nil {
					if paragraph, ok := doc.Paragraph(item.ParagraphID); ok {
						difference.ChapterID = paragraph.ChapterID
						difference.Preview = document.Preview(paragraph.Text, 48)
					}
				}
				byParagraph[item.ParagraphID] = difference
			}
			difference.Values = append(difference.Values, marker.DifferenceValue{
				BranchID: result.BranchID,
				Status:   item.Status,
			})
		}
	}
	result := make([]marker.Difference, 0, len(byParagraph))
	for _, difference := range byParagraph {
		distinct := make(map[marker.Status]struct{})
		for _, value := range difference.Values {
			distinct[value.Status] = struct{}{}
		}
		if len(distinct) < 2 {
			continue
		}
		sort.SliceStable(difference.Values, func(i, j int) bool {
			return difference.Values[i].BranchID < difference.Values[j].BranchID
		})
		result = append(result, *difference)
	}
	if doc != nil {
		sort.SliceStable(result, func(i, j int) bool {
			left, leftOK := doc.Paragraph(result[i].ParagraphID)
			right, rightOK := doc.Paragraph(result[j].ParagraphID)
			if leftOK && rightOK && left.Order != right.Order {
				return left.Order < right.Order
			}
			return result[i].ParagraphID < result[j].ParagraphID
		})
	}
	return result
}
