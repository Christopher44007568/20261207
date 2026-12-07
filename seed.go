package offlinepack

import (
	"os"
	"time"
)

const DemoQueueID = "queue-offline-approval-demo"

// SeedDemo creates deterministic local mock data for the offline review stage.
// It includes every exception class called out by the queue contract.
func SeedDemo(e *Engine) error {
	state := e.State()
	if len(state.Instructions) > 0 || len(state.Materials) > 0 {
		return nil
	}

	now := e.now()
	expired := now.Add(-24 * time.Hour)

	materials := []AddMaterialInput{
		{
			ID: "doc-request", Kind: KindDocument, Title: "离线审批申请单",
			FileName: "request.md", MIMEType: "text/markdown", Confirmed: true,
			Content:  []byte("# 离线审批申请单\n\n审批编号：OFFLINE-2026-0042\n申请事项：离线审批材料打包队列联调\n申请人：本地测试服务\n"),
			Metadata: map[string]string{"stage": "offline-review", "source": "structured-mock"},
		},
		{
			ID: "att-contract", Kind: KindAttachment, Title: "合作协议扫描件",
			FileName: "contract-v1.pdf", MIMEType: "application/pdf", Confirmed: true,
			Content:  []byte("%PDF-1.4\n% offline approval mock contract v1\nContract No: CONTRACT-2026-0042\n"),
			Metadata: map[string]string{"stage": "offline-review", "mockRole": "versioned-attachment"},
		},
		{
			ID: "att-id", Kind: KindAttachment, Title: "经办人身份证明",
			FileName: "id-card.jpg", MIMEType: "image/jpeg", Confirmed: true,
			Content:  []byte("\xff\xd8\xff\xe0mock-jpeg-id-card-2026-0042"),
			Metadata: map[string]string{"stage": "offline-review"},
		},
		{
			ID: "att-photo", Kind: KindAttachment, Title: "现场核验照片",
			FileName: "site-photo.png", MIMEType: "image/png", Confirmed: true,
			Content:  []byte("\x89PNG\r\n\x1a\nmock-png-site-verification-2026-0042"),
			Metadata: map[string]string{"stage": "offline-review"},
		},
		{
			ID: "att-evidence", Kind: KindAttachment, Title: "证据附件（模拟读取失败）",
			FileName: "evidence.jpg", MIMEType: "image/jpeg", Confirmed: true,
			Content:  []byte("evidence-bytes-that-will-be-removed-to-simulate-read-failure"),
			Metadata: map[string]string{"stage": "offline-review", "mockFault": "attachment_read_failed"},
		},
		{
			ID: "att-pending", Kind: KindAttachment, Title: "待确认补充材料",
			FileName: "pending-supplement.pdf", MIMEType: "application/pdf", Confirmed: false,
			Content:  []byte("%PDF-1.4\npending confirmation material\n"),
			Metadata: map[string]string{"stage": "offline-review", "confirmation": "pending"},
		},
		{
			ID: "att-expired", Kind: KindAttachment, Title: "过期授权书",
			FileName: "authorization.pdf", MIMEType: "application/pdf", Confirmed: true,
			ExpiresAt: &expired,
			Content:   []byte("%PDF-1.4\nexpired authorization\n"),
			Metadata:  map[string]string{"stage": "offline-review", "lifecycle": "expired-sample"},
		},
	}

	var brokenVersion *MaterialVersion
	for _, input := range materials {
		version, err := e.AddMaterial(input)
		if err != nil {
			return err
		}
		if input.ID == "att-evidence" {
			brokenVersion = version
		}
	}
	if brokenVersion != nil {
		path, err := e.Resolve(brokenVersion.Path)
		if err != nil {
			return err
		}
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
	}

	instructions := []AddInstructionInput{
		{
			ID: "ins-request", ApprovalNo: "OFFLINE-APP-001", Title: "申请单审批说明", Confirmed: true,
			FileName: "ins-request.md",
			Body:     []byte("# 申请单审批说明\n\n请核对申请单与协议版本。\n引用：doc-request@v1、att-contract@v1。\n"),
			References: []Reference{
				{MaterialID: "doc-request", Version: 1, Role: "document", Required: true},
				{MaterialID: "att-contract", Version: 1, Role: "contract", Required: true},
			},
			Metadata: map[string]string{"offlineStage": "review"},
		},
		{
			ID: "ins-contract", ApprovalNo: "OFFLINE-APP-002", Title: "协议版本复核说明", Confirmed: true,
			FileName: "ins-contract.md",
			Body:     []byte("# 协议版本复核说明\n\n仅复核审批说明明确引用的协议版本。\n引用：att-contract@v1。\n"),
			References: []Reference{
				{MaterialID: "att-contract", Version: 1, Role: "contract", Required: true},
			},
			Metadata: map[string]string{"offlineStage": "review"},
		},
		{
			ID: "ins-id", ApprovalNo: "OFFLINE-APP-003", Title: "身份与现场核验说明", Confirmed: true,
			FileName: "ins-id.md",
			Body:     []byte("# 身份与现场核验说明\n\n核对身份证明和现场照片。\n引用：att-id@v1、att-photo@v1。\n"),
			References: []Reference{
				{MaterialID: "att-id", Version: 1, Role: "identity", Required: true},
				{MaterialID: "att-photo", Version: 1, Role: "site-photo", Required: true},
			},
			Metadata: map[string]string{"offlineStage": "review"},
		},
		{
			ID: "ins-evidence", ApprovalNo: "OFFLINE-APP-004", Title: "证据附件读取说明", Confirmed: true,
			FileName: "ins-evidence.md",
			Body:     []byte("# 证据附件读取说明\n\n该样本故意缺少附件文件，用于验证单项失败隔离。\n引用：att-evidence@v1。\n"),
			References: []Reference{
				{MaterialID: "att-evidence", Version: 1, Role: "evidence", Required: true},
			},
			Metadata: map[string]string{"offlineStage": "review", "faultCase": "read-failure"},
		},
		{
			ID: "ins-pending", ApprovalNo: "OFFLINE-APP-005", Title: "待确认材料审批说明", Confirmed: true,
			FileName: "ins-pending.md",
			Body:     []byte("# 待确认材料审批说明\n\n附件尚未确认，不得进入完成包。\n引用：att-pending@v1。\n"),
			References: []Reference{
				{MaterialID: "att-pending", Version: 1, Role: "supplement", Required: true},
			},
			Metadata: map[string]string{"offlineStage": "review", "faultCase": "unconfirmed"},
		},
		{
			ID: "ins-expired", ApprovalNo: "OFFLINE-APP-006", Title: "过期授权复核说明", Confirmed: true,
			FileName: "ins-expired.md",
			Body:     []byte("# 过期授权复核说明\n\n过期文件应归档到 history，而不是静默删除。\n引用：att-expired@v1。\n"),
			References: []Reference{
				{MaterialID: "att-expired", Version: 1, Role: "authorization", Required: true},
			},
			Metadata: map[string]string{"offlineStage": "review", "faultCase": "expired"},
		},
	}

	queueItems := []struct{ ID, InstructionID string }{
		{"qi-request", "ins-request"},
		{"qi-contract", "ins-contract"},
		{"qi-id", "ins-id"},
		{"qi-evidence", "ins-evidence"},
		{"qi-pending", "ins-pending"},
		{"qi-expired", "ins-expired"},
	}
	for _, item := range queueItems {
		if _, err := e.AddInstruction(findInstruction(instructions, item.InstructionID)); err != nil {
			return err
		}
		if _, err := e.AddQueueItem(item.ID, item.InstructionID); err != nil {
			return err
		}
	}

	if _, err := e.ValidateQueue(); err != nil {
		return err
	}
	_ = now
	return nil
}

func findInstruction(all []AddInstructionInput, id string) AddInstructionInput {
	for _, input := range all {
		if input.ID == id {
			return input
		}
	}
	return AddInstructionInput{}
}
