package queue

import "offlinequeue/internal/domain"

const (
	DemoGroupCustomer = "g-demo-customer"
	DemoGroupOrder    = "g-demo-order"
	DemoGroupInvoice  = "g-demo-invoice"
	DemoGroupManual   = "g-demo-manual"

	DemoCreateCustomer   = "op-demo-create-customer"
	DemoEditPhone        = "op-demo-edit-phone"
	DemoEditNote         = "op-demo-edit-note"
	DemoTimeoutEdit      = "op-demo-timeout-edit"
	DemoDeleteCustomer   = "op-demo-delete-customer"
	DemoStaleAfterDelete = "op-demo-stale-after-delete"
	DemoCreateOrder      = "op-demo-create-order"
	DemoEditOrder        = "op-demo-edit-order"
	DemoStaleVersionEdit = "op-demo-stale-version-edit"
	DemoManualCreate     = "op-demo-manual-create"
)

// SeedDemo installs a deterministic narrative without starting replay.
func SeedDemo(e *Engine) error {
	inputs := []AddOperationInput{
		{
			ID: DemoCreateCustomer, GroupID: DemoGroupCustomer, GroupName: "客户档案分支 A",
			Name: "新增客户", RecordID: "rec-customer-001", Kind: domain.KindCreate,
			Fields: map[string]any{"name": "林晓", "phone": "138-0000-0001", "city": "上海"},
		},
		{
			ID: DemoEditPhone, GroupID: DemoGroupCustomer, Name: "更新手机号",
			RecordID: "rec-customer-001", Kind: domain.KindUpdate, BaseVersion: 1,
			Fields:       map[string]any{"phone": "139-0000-0002"},
			Dependencies: []string{DemoCreateCustomer},
		},
		{
			ID: DemoEditNote, GroupID: DemoGroupCustomer, Name: "补充备注",
			RecordID: "rec-customer-001", Kind: domain.KindUpdate, BaseVersion: 2,
			Fields:       map[string]any{"note": "优先在工作日下午联系"},
			Dependencies: []string{DemoEditPhone},
		},
		{
			ID: DemoTimeoutEdit, GroupID: DemoGroupCustomer, Name: "超时后重放的核验编辑",
			RecordID: "rec-customer-001", Kind: domain.KindUpdate, BaseVersion: 3,
			Fields:       map[string]any{"verified": true, "channel": "offline-queue"},
			Dependencies: []string{DemoEditNote},
		},
		{
			ID: DemoDeleteCustomer, GroupID: DemoGroupCustomer, Name: "删除客户档案",
			RecordID: "rec-customer-001", Kind: domain.KindDelete, BaseVersion: 4,
			Dependencies: []string{DemoTimeoutEdit},
		},
		{
			ID: DemoStaleAfterDelete, GroupID: DemoGroupCustomer, Name: "删除后的失效编辑",
			RecordID: "rec-customer-001", Kind: domain.KindUpdate, BaseVersion: 4,
			Fields:       map[string]any{"note": "这条编辑晚于删除，不应发送"},
			Dependencies: []string{DemoDeleteCustomer},
		},
		{
			ID: DemoCreateOrder, GroupID: DemoGroupOrder, GroupName: "订单分支 B",
			Name: "新增离线订单", RecordID: "rec-order-001", Kind: domain.KindCreate,
			Fields: map[string]any{"title": "离线变更队列验证订单", "amount": 12800, "currency": "CNY"},
		},
		{
			ID: DemoEditOrder, GroupID: DemoGroupOrder, Name: "修改订单金额",
			RecordID: "rec-order-001", Kind: domain.KindUpdate, BaseVersion: 1,
			Fields:       map[string]any{"amount": 13800, "coupon": "QUEUE-2026"},
			Dependencies: []string{DemoCreateOrder},
		},
		{
			ID: DemoStaleVersionEdit, GroupID: DemoGroupInvoice, GroupName: "发票版本冲突分支 C",
			Name: "基于旧版本改发票状态", RecordID: "rec-invoice-001", Kind: domain.KindUpdate,
			BaseVersion: 1, Fields: map[string]any{"status": "paid"},
		},
		{
			ID: DemoManualCreate, GroupID: DemoGroupManual, GroupName: "手动暂停分支 D",
			Name: "等待用户恢复的记录", RecordID: "rec-manual-001", Kind: domain.KindCreate,
			Fields: map[string]any{"title": "手动分支"},
		},
	}
	for _, in := range inputs {
		if _, _, err := e.AddOperation(in); err != nil {
			return err
		}
	}
	if _, err := e.Pause(ControlSelector{GroupIDs: []string{DemoGroupManual}}); err != nil {
		return err
	}
	return nil
}
