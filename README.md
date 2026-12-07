# 广播频道选择同步（BroadcastChannel Selection Sync）

基于 `BroadcastChannel` 的跨标签页选择同步示例，配合 Go 本地服务按业务编号检索样例。

## 功能总览

- 三种同步策略，可随时切换并重新核对当前状态：
  - `full` 同步全部：选择与计数都按版本号收敛。
  - `count` 仅同步计数：只接收计数，本地选择保持不变。
  - `isolated` 完全隔离：不应用任何远程状态，消息仍保留在历史中。
- 同一字段连续操作通过单调递增的 `version` 收敛；旧消息/迟到响应只进入历史，不覆盖新状态。
- 每次变更写入 `localStorage`，关闭来源标签页后最终结果仍保留；重新打开标签页自动恢复。
- “最终确认”后重复处理沿用确认结果，检索返回的新数据不会覆盖已确认选择。
- Go 本地服务按业务编号检索样例，每个任务拥有独立 `context`，可单独取消且互不影响。
- 取消或失败的检索会广播追踪信息，保留来源标签页、版本号与失败位置（stage）。

## 目录结构

```
cmd/server/main.go        服务入口
server/                   Go HTTP 服务（任务注册表、分阶段检索、可取消任务）
web/index.html            演示页面
web/styles.css            样式
web/js/sync-engine.js     BroadcastChannel 同步引擎（模式、版本、历史、持久化）
web/js/api-client.js      Go 服务客户端与版本化检索流程
web/js/app.js             页面装配
tests/                    Node 内置测试框架（.cjs）与 Go 测试（server/）
```

## 运行

```bash
# 启动本地服务（默认 :8080，托管 web/ 静态资源）
go run ./cmd/server -addr :8080 -static web

# 或使用 npm 脚本
npm run serve
```

浏览器打开 `http://localhost:8080/`，再复制一个标签页即可观察跨标签页同步。
可用业务编号：`BIZ-1001`、`BIZ-1002`、`BIZ-1003`；传入未知编号会返回失败并记录失败位置。

## 测试

```bash
# 前端引擎、API 客户端与双标签页集成测试（Node >= 18，无需第三方依赖）
npm test

# Go 服务测试（取消隔离、失败位置、未找到编号等）
go test ./...
```

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| POST | `/api/tasks` | 提交检索任务，body：`{"businessNo":"BIZ-1001"}`，返回 202 与任务 ID |
| GET | `/api/tasks/{id}` | 查询任务状态与结果 |
| POST | `/api/tasks/{id}/cancel` | 独立取消该任务，其他任务不受影响 |
| GET | `/api/samples/{businessNo}` | 直接检索样例（同步分阶段流程） |

任务状态：`running` / `succeeded` / `failed` / `canceled`。取消或失败时返回
`failedStage`（`validate` / `query` / `hydrate`）与错误信息，便于定位失败位置。

## 关键设计

### 版本收敛

每个字段携带 `version`，本地每次提交自增。接收远程消息时：

- 远程版本低于本地版本：仅写入历史（`stale-history-only`），当前状态不变。
- 远程版本更新：按当前模式应用（全量或仅计数）。
- 检索响应额外携带 `baseVersion`（发起检索时字段所处的代次）；响应到达时若
  字段已前进到其他代次，响应判定为过期，只进入历史。

### 模式切换与重新核对

切换到 `full` / `count` 时引擎广播 `sync-request`，在线标签页回传
`sync-response`（count 模式剥离选择，仅保留计数），触发一次基于版本的重新核对；
切换到 `isolated` 后停止应用远程状态，但历史继续记录所有消息。

### 持久化与最终确认

字段状态保存在 `localStorage` 的 `bcsync.state.v1`，策略保存在 `bcsync.mode.v1`。
点击“确认当前选择”后字段 `confirmed=true`；此后任何检索结果都不会覆盖该字段，
“重新处理”直接返回已确认的最终选择。

### 取消追踪

取消或失败的任务通过 `trace` 消息广播，负载包含 `source`（来源标签页）、
`version`、`taskId`、`businessNo`、`status` 与 `failedStage`，在“检索问题追踪”
面板与历史中均可查看。
