# Pulse · 移动端下拉刷新冲突协调器

一个面向移动端的动态流示例：下拉刷新只在页面顶部、嵌套列表顶部且没有输入冲突时触发；嵌套列表与页面滚动到边界后按固定规则接管手势。数据服务使用 Go 实现，按请求到达顺序释放结果，并在并发、切目标、隐藏页面时保留原始请求身份与操作上下文。

## 快速开始

```bash
go run ./cmd/feedservice -addr :8080
# 打开 http://localhost:8080
```

也可以使用：

```bash
npm run serve
```

## 手势与状态规则

- **双顶才刷新**：`pageScrollTop <= 0.5`、嵌套列表在顶部、输入框未聚焦且输入法未组合时，下拉才归刷新。
- **边界归属**：向下拖时先由嵌套列表消费；列表到顶后，页面未到顶则交给页面；页面也在顶部才评估下拉刷新。向上拖时先由列表消费，列表到底后交给页面。
- **输入冲突**：搜索框聚焦或 IME 组合中，下拉手势归输入/列表，不触发刷新；`Alt+R` 和顶部刷新按钮仍提供显式入口。
- **取消恢复**：拖拽取消、低于阈值、`touchcancel`、`pointercancel` 或 `Esc` 都会把页面与嵌套列表恢复到捕获的基线位置。
- **隐藏中止**：`visibilitychange` / `pagehide` 会中止在途请求、清空协调器环境并暂停刷新；回到前台后重新读取真实 DOM 前置项。
- **不伪造前置项**：返回前台时若缺少滚动位置、输入状态或目标，状态进入 `needs-resync`，不会用 `0`、默认目标或默认输入状态补值。
- **操作上下文**：每次刷新在开始时冻结 `requestId + target + filter + trigger`。刷新中快速切换目标时，响应只写回原目标；新目标不会被旧响应污染。

刷新结果按 Go 服务的释放顺序到达。每个响应都带原始 `requestId`、`sequence`、`target`，前端写入缓存时也只使用冻结的上下文，而不是当前界面目标。

## 键盘入口

- `Alt+R`：显式刷新当前目标，不受页面滚动位置限制。
- 顶部“刷新”按钮：可聚焦、可点击的等价入口。
- 目标标签支持方向键左右切换。
- 拖拽过程中按 `Esc` 取消并恢复滚动。

## Go 数据服务

服务内部使用单个有序 dispatcher。请求在入队时获得到达序号，响应严格按队列顺序释放，即使后一个请求的生成或释放代价更小也不能越过前一个。HTTP 层拒绝缺失身份或目标的请求。

| 路由 | 说明 |
| --- | --- |
| `GET /api/feed?target=following&request_id=...` | 返回有序动态快照；`requestId` 原样保留 |
| `GET /api/feed?target=...&request_id=...&cursor=...&limit=...` | 分页快照，`sequence` 为服务释放顺序 |
| `GET /api/targets` | 支持的目标列表 |
| `GET /api/health` | 健康检查 |

缺失 `request_id` / `target` 返回 `400`；未知目标返回 `422`；服务不会为它们合成默认值。

响应示例：

```json
{
  "requestId": "following:18f...",
  "sequence": 12,
  "target": "following",
  "nextCursor": "8",
  "items": [],
  "arrivedAt": "2026-12-07T08:00:00Z",
  "releasedAt": "2026-12-07T08:00:00.006Z"
}
```

## 前端结构

| 文件 | 职责 |
| --- | --- |
| `internal/server/web/js/coordinator.js` | 前置项校验、边界归属规则、阻尼距离、状态与归属枚举 |
| `internal/server/web/js/refresh-coordinator.js` | 手势/键盘刷新状态机、冻结操作上下文、隐藏与恢复 |
| `internal/server/web/js/api.js` | 请求身份校验、目标校验、响应 envelope 校验 |
| `internal/server/web/js/app.js` | 真实 DOM 环境读取、触摸/鼠标手势、目标切换、缓存与界面装配 |
| `internal/feed/service.go` | 按到达顺序释放的 Go 请求队列 |
| `internal/feed/targets.go` | 目标模板与稳定内容 |
| `internal/server/server.go` | HTTP 路由、错误分类、嵌入式前端与安全头 |

## 测试

```bash
go test ./...          # Go 顺序队列、身份保留、前置项拒绝、HTTP 路由
npm test               # 协调器状态机、边界规则、隐藏恢复、API 校验
./scripts/smoke.sh     # 启动真实 Go 服务并检查健康、缺参、目标与页面
```

已覆盖的关键行为：

- 缺失前置项不补默认值；隐藏后 `resume(null)` 进入 `needs-resync`
- 嵌套/页面/输入/下拉四类归属
- 下拉阈值、取消恢复、成功刷新后恢复
- 键盘刷新与 `Esc` 取消
- 刷新中切目标仍返回原 `requestId` 和原 `target`
- Go 服务按到达顺序释放、响应身份不串线
