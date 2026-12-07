package feed

// KnownTarget reports whether target can be used without inventing a scope.
func KnownTarget(target string) bool {
	_, ok := targetTemplates[target]
	return ok
}

// Targets returns the supported targets in presentation order.
func Targets() []string {
	return []string{"following", "discover", "nearby"}
}

type template struct {
	kind   string
	author string
	handle string
	avatar string
	title  string
	body   string
	meta   string
	accent string
}

var targetTemplates = map[string][]template{
	"following": {
		{
			kind: "note", author: "林澄", handle: "@chen", avatar: "林",
			title: "把下午的时间留给一件小事",
			body:  "今天重新整理了窗边的书桌，顺手把最近的灵感都贴到了墙上。",
			meta:  "关注的人", accent: "coral",
		},
		{
			kind: "photo", author: "阿屿", handle: "@yu", avatar: "屿",
			title: "海边的风比天气预报更早到",
			body:  "走到堤岸尽头时云刚好散开，拍下了一张不需要滤镜的照片。",
			meta:  "关注的人", accent: "blue",
		},
		{
			kind: "link", author: "Momo", handle: "@momo", avatar: "M",
			title: "一份适合周末慢慢看的阅读清单",
			body:  "从城市散步到食物记忆，五篇长文刚好填满一个安静的下午。",
			meta:  "关注的人", accent: "mint",
		},
		{
			kind: "event", author: "周野", handle: "@zhou", avatar: "周",
			title: "周四晚，旧书店的灯会亮到十点",
			body:  "带上你正在读的那本书，来交换一段不赶时间的对话。",
			meta:  "关注的人", accent: "amber",
		},
	},
	"discover": {
		{
			kind: "story", author: "一页城市", handle: "@onecity", avatar: "页",
			title: "被忽略的街角，藏着城市真正的节奏",
			body:  "绕开主干道之后，修理铺、花店和早点摊组成了另一条时间线。",
			meta:  "编辑精选", accent: "violet",
		},
		{
			kind: "photo", author: "黎夏", handle: "@lixia", avatar: "黎",
			title: "雨停后的四十分钟",
			body:  "积水倒映着招牌，路面像一块刚擦干净的深色玻璃。",
			meta:  "发现", accent: "blue",
		},
		{
			kind: "note", author: "慢慢研究所", handle: "@slowlab", avatar: "慢",
			title: "不把休息当作奖励",
			body:  "真正恢复精力的方式，往往不是完成更多，而是允许自己暂停。",
			meta:  "发现", accent: "mint",
		},
		{
			kind: "link", author: "远山", handle: "@mountain", avatar: "山",
			title: "适合带出门的三首环境音乐",
			body:  "从清晨车站到夜里回家的路，声音替你保留一点空白。",
			meta:  "发现", accent: "amber",
		},
	},
	"nearby": {
		{
			kind: "event", author: "桥下市集", handle: "@market", avatar: "集",
			title: "周六 10:00 · 桥下小型市集",
			body:  "地址：临江路 18 号。手作、咖啡和旧物，距你 850 米。",
			meta:  "步行 11 分钟", accent: "coral",
		},
		{
			kind: "place", author: "白塔咖啡", handle: "@baita", avatar: "塔",
			title: "新豆子上架，今天有试饮",
			body:  "浅烘柑橘调，店里还留了靠窗的位置，步行 6 分钟可达。",
			meta:  "距你 420 米", accent: "amber",
		},
		{
			kind: "photo", author: "南岸公园", handle: "@park", avatar: "园",
			title: "傍晚的草地正在变得金黄",
			body:  "风不大，适合带一块毯子坐到天色完全暗下来。",
			meta:  "距你 1.2 公里", accent: "mint",
		},
		{
			kind: "event", author: "小剧场", handle: "@stage", avatar: "剧",
			title: "今晚 19:30 · 即兴喜剧开放场",
			body:  "还有少量站票，结束后可以在院子里聊一会儿。",
			meta:  "距你 980 米", accent: "violet",
		},
	},
}
