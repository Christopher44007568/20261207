// Package dataset 提供键盘数据标注器的本地联调样本与标签目录。
// 所有数据均为内置假数据，稳定 ID 是前端筛选/排序后保持当前样本的唯一锚点。
package dataset

// Label 是一个可选标签，Key 为键盘快捷选择键（数字键）。
type Label struct {
	ID    string `json:"id"`
	Key   string `json:"key"`
	Name  string `json:"name"`
	Short string `json:"short"`
	Color string `json:"color"`
}

// Sample 是一条待标注数据（中文用户反馈）。
// BaseLabel 是数据集自带的“原标签”，可能为空；用户标注草稿按 ID 单独保存。
type Sample struct {
	ID         string `json:"id"`
	Seq        int    `json:"seq"`
	Channel    string `json:"channel"`
	Text       string `json:"text"`
	ReceivedAt string `json:"receivedAt"`
	BaseLabel  string `json:"baseLabel,omitempty"`
}

// Labels 返回固定的六个标签及其数字快捷键。
func Labels() []Label {
	return []Label{
		{ID: "defect", Key: "1", Name: "产品缺陷", Short: "缺陷", Color: "#d64545"},
		{ID: "feature", Key: "2", Name: "功能建议", Short: "建议", Color: "#2f6fed"},
		{ID: "consult", Key: "3", Name: "使用咨询", Short: "咨询", Color: "#8a5cf6"},
		{ID: "logistics", Key: "4", Name: "物流售后", Short: "物流", Color: "#e08a1e"},
		{ID: "praise", Key: "5", Name: "表扬好评", Short: "表扬", Color: "#2ea043"},
		{ID: "other", Key: "6", Name: "其他", Short: "其他", Color: "#6b7280"},
	}
}

// Samples 返回 24 条确定性样本；ID 永不随排序/筛选变化。
func Samples() []Sample {
	return []Sample{
		{ID: "kb-0001", Seq: 1, Channel: "App", ReceivedAt: "2026-12-01T09:12:00+08:00", BaseLabel: "defect",
			Text: "更新到最新版后，首页信息流经常加载到一半就白屏，必须杀掉 App 重开。"},
		{ID: "kb-0002", Seq: 2, Channel: "小程序", ReceivedAt: "2026-12-01T10:05:00+08:00",
			Text: "希望订单页能加一个“再次购买”按钮，现在每次都要重新搜索商品。"},
		{ID: "kb-0003", Seq: 3, Channel: "工单", ReceivedAt: "2026-12-01T11:20:00+08:00", BaseLabel: "logistics",
			Text: "包裹显示已签收但我没有收到，快递柜取件码也没有发过来。"},
		{ID: "kb-0004", Seq: 4, Channel: "Web", ReceivedAt: "2026-12-01T13:40:00+08:00",
			Text: "请问企业版怎么添加第二个管理员？后台里找不到权限设置入口。"},
		{ID: "kb-0005", Seq: 5, Channel: "App", ReceivedAt: "2026-12-01T15:02:00+08:00", BaseLabel: "praise",
			Text: "新版本的深色模式太舒服了，晚上刷页面眼睛不累，点赞！"},
		{ID: "kb-0006", Seq: 6, Channel: "App", ReceivedAt: "2026-12-02T08:30:00+08:00",
			Text: "搜索结果里点进商品详情再返回，列表位置总是回到顶部，浏览体验很差。"},
		{ID: "kb-0007", Seq: 7, Channel: "客服会话", ReceivedAt: "2026-12-02T09:15:00+08:00", BaseLabel: "logistics",
			Text: "我申请的退款已经三天了还没到账，订单号 88213，请帮忙催一下。"},
		{ID: "kb-0008", Seq: 8, Channel: "Web", ReceivedAt: "2026-12-02T10:48:00+08:00",
			Text: "建议支持把常用筛选条件保存成模板，比如“华东区+待处理”一键切换。"},
		{ID: "kb-0009", Seq: 9, Channel: "小程序", ReceivedAt: "2026-12-02T12:05:00+08:00", BaseLabel: "defect",
			Text: "小程序里上传图片时，选完图预览是旋转 90 度的，原图方向明明是正的。"},
		{ID: "kb-0010", Seq: 10, Channel: "App", ReceivedAt: "2026-12-02T14:22:00+08:00",
			Text: "消息通知有时候延迟十几分钟，优惠券到期提醒都过了才弹出来。"},
		{ID: "kb-0011", Seq: 11, Channel: "工单", ReceivedAt: "2026-12-02T16:10:00+08:00",
			Text: "发票抬头开错了一个字，请问可以作废重开吗？需要提供什么材料？"},
		{ID: "kb-0012", Seq: 12, Channel: "App", ReceivedAt: "2026-12-03T09:00:00+08:00", BaseLabel: "feature",
			Text: "能不能加一个离线缓存功能？地铁里没信号时也想能看已加载的订单。"},
		{ID: "kb-0013", Seq: 13, Channel: "Web", ReceivedAt: "2026-12-03T10:30:00+08:00",
			Text: "批量导出 Excel 时超过五千行就失败，提示网络错误，但网络明明正常。"},
		{ID: "kb-0014", Seq: 14, Channel: "客服会话", ReceivedAt: "2026-12-03T11:55:00+08:00", BaseLabel: "praise",
			Text: "客服小哥两分钟就解决了我的账号绑定问题，响应很快，非常满意。"},
		{ID: "kb-0015", Seq: 15, Channel: "小程序", ReceivedAt: "2026-12-03T13:15:00+08:00",
			Text: "地址簿里删除旧地址后，下单页默认地址还是它，导致寄错了一次。"},
		{ID: "kb-0016", Seq: 16, Channel: "App", ReceivedAt: "2026-12-03T15:40:00+08:00", BaseLabel: "logistics",
			Text: "为什么我的会员到期时间比购买时承诺的少了一个月？订单里有记录。"},
		{ID: "kb-0017", Seq: 17, Channel: "Web", ReceivedAt: "2026-12-04T09:20:00+08:00",
			Text: "希望数据看板能自定义指标卡片，现在固定的六个卡片里有两个我根本用不到。"},
		{ID: "kb-0018", Seq: 18, Channel: "工单", ReceivedAt: "2026-12-04T10:05:00+08:00", BaseLabel: "logistics",
			Text: "退货寄回的快递单号填写后一直显示“待揽收”，但快递员已经取走两天了。"},
		{ID: "kb-0019", Seq: 19, Channel: "App", ReceivedAt: "2026-12-04T11:30:00+08:00",
			Text: "安卓端扫码登录网页版时，扫完码手机上没有确认按钮，卡在授权页。"},
		{ID: "kb-0020", Seq: 20, Channel: "小程序", ReceivedAt: "2026-12-04T14:00:00+08:00",
			Text: "拼团成功后没有任何提醒，还是朋友告诉我才知道，建议加个服务通知。"},
		{ID: "kb-0021", Seq: 21, Channel: "Web", ReceivedAt: "2026-12-05T09:45:00+08:00", BaseLabel: "consult",
			Text: "开放平台的回调签名校验一直返回 401，文档里的示例代码和实际字段好像不一致。"},
		{ID: "kb-0022", Seq: 22, Channel: "App", ReceivedAt: "2026-12-05T10:50:00+08:00",
			Text: "最近三个版本耗电明显变快，待机一晚上掉电 30%，机型是 Pixel 8。"},
		{ID: "kb-0023", Seq: 23, Channel: "客服会话", ReceivedAt: "2026-12-05T16:20:00+08:00",
			Text: "你们这个活动规则太复杂了，满减、券、积分能不能叠加，看了半天没看懂。"},
		{ID: "kb-0024", Seq: 24, Channel: "Web", ReceivedAt: "2026-12-06T09:10:00+08:00",
			Text: "整体用着还行，就是希望报表能支持定时发到邮箱，省得每天手动导出。"},
	}
}

// LabelByID 按 ID 查找标签，未找到返回 nil。
func LabelByID(id string) *Label {
	for i := range Labels() {
		if Labels()[i].ID == id {
			return &Labels()[i]
		}
	}
	return nil
}
