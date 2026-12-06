package main

import "fmt"

// seed 构造打印审环节的三条批量记录，各自带独立版本线。
func seed(s *store) {
	s.records = []string{"APR-1001", "APR-1002", "APR-1003"}

	rows := func(n int, prefix string) []TableRow {
		out := make([]TableRow, 0, n)
		for i := 1; i <= n; i++ {
			out = append(out, TableRow{
				Item:   fmt.Sprintf("%s物料-%02d", prefix, i),
				Spec:   fmt.Sprintf("SP-%d00", i),
				Qty:    i * 2,
				Amount: float64(i) * 128.5,
			})
		}
		return out
	}

	s.contents["APR-1001"] = []Content{{
		RecordID: "APR-1001", Version: 3, Title: "办公设备采购审批单",
		Fields: []Field{
			{Key: "applicant", Label: "申请人", Value: "王敏", Required: true},
			{Key: "dept", Label: "申请部门", Value: "行政部", Required: true},
			{Key: "reason", Label: "申请事由", Value: "", Required: true},
			{Key: "budget", Label: "预算科目", Value: "OA-2026-018", Required: true},
			{Key: "phone", Label: "联系电话", Value: "", Required: false},
		},
		Rows: rows(28, "办公"),
		Signatures: []Signature{
			{Role: "申请人", Name: "王敏", Date: "2026-12-01", Signed: true},
			{Role: "部门负责人", Name: "李强", Date: "2026-12-02", Signed: true},
			{Role: "财务审核", Name: "", Date: "", Signed: false},
			{Role: "总经理", Name: "", Date: "", Signed: false},
		},
		UpdatedAt: "2026-12-05T10:20:00+08:00",
	}}

	s.contents["APR-1002"] = []Content{{
		RecordID: "APR-1002", Version: 1, Title: "差旅费报销审批单",
		Fields: []Field{
			{Key: "applicant", Label: "申请人", Value: "赵磊", Required: true},
			{Key: "dept", Label: "申请部门", Value: "市场部", Required: true},
			{Key: "reason", Label: "申请事由", Value: "华东客户拜访", Required: true},
			{Key: "budget", Label: "预算科目", Value: "", Required: true},
		},
		Rows: rows(9, "差旅"),
		Signatures: []Signature{
			{Role: "申请人", Name: "赵磊", Date: "2026-12-03", Signed: true},
			{Role: "部门负责人", Name: "", Date: "", Signed: false},
		},
		UpdatedAt: "2026-12-04T09:00:00+08:00",
	}}

	s.contents["APR-1003"] = []Content{{
		RecordID: "APR-1003", Version: 2, Title: "固定资产报废审批单",
		Fields: []Field{
			{Key: "applicant", Label: "申请人", Value: "陈芳", Required: true},
			{Key: "dept", Label: "申请部门", Value: "信息部", Required: true},
			{Key: "reason", Label: "申请事由", Value: "设备超期服役", Required: true},
			{Key: "budget", Label: "预算科目", Value: "FA-2026-104", Required: true},
		},
		Rows: rows(16, "资产"),
		Signatures: []Signature{
			{Role: "申请人", Name: "陈芳", Date: "2026-12-02", Signed: true},
			{Role: "部门负责人", Name: "周杰", Date: "2026-12-03", Signed: true},
			{Role: "资产管理员", Name: "吴迪", Date: "2026-12-04", Signed: true},
		},
		UpdatedAt: "2026-12-05T16:40:00+08:00",
	}}

	s.checkpoints = []Checkpoint{
		{ID: "cp-1", CreatedAt: "2026-11-28T18:00:00+08:00", Note: "打印审环节初版"},
		{ID: "cp-2", CreatedAt: "2026-12-03T12:00:00+08:00", Note: "加入签名区避分页"},
		{ID: "cp-3", CreatedAt: "2026-12-06T09:30:00+08:00", Note: "当前检查点"},
	}
}
