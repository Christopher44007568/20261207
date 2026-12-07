# 离线变更队列（Offline Change Queue）

使用 Go 标准库实现的离线记录变更队列、版本比较 Mock Server 和原生 Web 控制台。
队列把 `create / update / delete` 操作按显式依赖与同记录生命周期拓扑排序，
以稳定操作身份做幂等重放；每个状态变更都原子写入并 fsync，刷新或重启后可恢复
队列状态、失败原因、审计和最后确认位置。

## 快速开始

```sh
# 运行主服务：默认内嵌 Go Mock Server，并托管 web/ 控制台
go run ./cmd/offlinequeue -addr 127.0.0.1:18043 -data-dir ./data

# 打开 http://127.0.0.1:18043
```

也可以单独启动 Go Mock Server，再让队列服务通过 HTTP 调用它：

```sh
go run ./cmd/mockserver -addr 127.0.0.1:18044
go run ./cmd/offlinequeue -addr 127.0.0.1:18043 \
  -data-dir ./data-external \
  -mock-url http://127.0.0.1:18044
```

常用命令：

```sh
make fmt
make test       # Go 全量测试
make race       # Go race 测试
make web-test   # Node 阶段守卫测试
make check      # gofmt 提示、go vet、Go 测试、Node 测试
```

## 需求与实现对照

| 需求 | 实现位置与验证 |
| --- | --- |
| 新增、编辑、删除按依赖排序 | `internal/queue/planner.go` 构建显式依赖 + 同分支同记录生命周期边，Kahn 拓扑排序；`TestDependencyOrderPauseGroupDoesNotAffectOtherBranch` 断言 `create → update → delete` |
| 暂停、恢复、放弃指定操作/组 | `internal/queue/operations.go` 的 `Pause/Resume/Discard` 选择器支持 `operationIds` 与 `groupIds`；HTTP 路由和 `web/app.js` 提供按钮 |
| 暂停或放弃一组不影响其他分支 | 组状态与调度过滤隔离；`TestDependencyOrderPauseGroupDoesNotAffectOtherBranch`、`TestDiscardGroupIsolation` 验证 B/D 分支继续成功且不调用被隔离后端 |
| 重复重放按操作身份去重 | 队列操作 `ID` 同时作为 `Idempotency-Key`；Mock 有 `ledger[operationId]`，重复调用返回 `duplicate:true` 和原回执，不推进版本 |
| 重复重放不产生重复记录 | `TestVersionComparisonAndOperationIdentityDedupe`、`TestDemoNarrativeTimeoutConflictCheckpointAndRebase`、HTTP 并发重放测试 |
| 刷新后恢复队列状态和失败原因 | `internal/store/store.go` 原子 JSON 快照（临时文件 + fsync + rename + 目录 fsync）；`queue.New` 恢复状态并把崩溃中的 `running` 重置为 `queued`；重启测试断言 `version_conflict/currentVersion=3` |
| 恢复最后确认位置 | `domain.Checkpoint` 含全局最后操作和按组游标；每次成功提交后持久化；重启测试断言客户分支游标为删除 `v5` |
| Go Mock 重放一次超时调用 | `internal/mockbackend/server.go` 的 `ArmTimeoutOnce` 只消费一次；演示操作 `op-demo-timeout-edit` 首次超时、队列瞬时重试后成功，`attempts=2` |
| Mock 支持版本比较 | `BaseVersion` 与当前记录版本比较，不匹配返回 `409 version_conflict` 和 `currentVersion`；删除后编辑返回 `410 record_deleted` |
| 删除优先于已失效的后续编辑 | `DetectStaleAfterDelete` 在删除确认后把同记录后续 `update` 标记为 `stale/stale_after_delete`，不再发送；`TestDeletePrecedesStaleTrailingEditAndRestores` |
| 不同入口并行处理、卸载后结果只入审计 | `web/stage.js` 的 `StageController` 维护挂载代际；晚到结果调用 `/api/audit/events`；`web/test/stage.test.mjs` 验证 audit-only；页面“并行环节实验室”可卸载延迟环节 |
| 真实落盘后界面才显示完成 | 每次快照返回 `DiskReceipt{path,bytes,sha256,synced}`；`canShowStageComplete` 要求 `persisted + settled + remaining=0 + disk.synced`；浏览器冒烟验证完成横幅和磁盘 Pill |

## 架构与数据流

```text
web/ 原生控制台（ES Modules）
  ├─ app.js          队列渲染、控制指令、完成横幅、页面卸载审计
  ├─ stage-lab.js    多入口并行环节卡片与卸载竞态
  ├─ stage.js        StageController：挂载状态、晚到结果 audit-only、落盘完成条件
  ├─ render.js       无框架 DOM 渲染
  └─ api.js          fetch/JSON 客户端
          │ 同源 /api/*
          ▼
internal/httpapi     HTTP 信封、路由、错误映射、go:embed 控制台
          │
          ▼
internal/queue       Engine：状态机、拓扑规划、重放循环、控制、检查点、Rebase
  ├─ planner.go      依赖图、稳定拓扑序、删除后失效、阻塞检测
  ├─ operations.go   入队、暂停/恢复/放弃选择器
  ├─ replay.go       每操作尝试、瞬时超时重试、失败分类、检查点提交
  ├─ seed.go         确定性演示叙事
  └─ worker.go       可选后台 worker
          │
          ├─ internal/store      queue-state.json 原子快照 + audit.jsonl fsync
          └─ internal/backend   Backend 契约
                    │
                    ▼
          internal/mockbackend   版本化记录、身份账本、单次超时、HTTP/Client
          cmd/mockserver         独立 Go Mock Server
```

一次重放的关键顺序是：

1. 从持久化快照加载队列；若进程崩溃时存在 `running`，先恢复为 `queued`，依赖 Mock 身份账本避免重复效果。
2. 构建显式依赖边，并为同一分支、同一记录的操作补生命周期边；拓扑排序同时让删除在已确认删除后的失效编辑之前生效。
3. 选择第一个满足依赖、分组未暂停/放弃、状态可调度的操作；调用前把 `running + attempts` 持久化。
4. 调用 Mock/真实后端；超时、5xx 等可重试错误在同一轮做有界退避重试，版本冲突等错误保留结构化原因。
5. 成功后写入 `receipt`、更新组游标和全局最后确认位置；失败后写入 `lastError`；每个终态都原子保存快照并追加审计。
6. 重复重放只选择 `queued/failed`；`succeeded` 操作不会再次发送。即使同一操作 ID 被并发或重试送达 Mock，Mock 也只应用一次并返回原回执。

## HTTP API

所有成功响应使用 `{"ok":true,"data":...}`，错误使用 `{"ok":false,"error":{"code","message","httpStatus"}}`。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `GET` | `/healthz` | 服务、状态文件和审计路径 |
| `GET` | `/api/state` | 队列、分组、检查点和最近磁盘回执 |
| `POST` | `/api/operations` | 加入操作；`id` 即操作身份，相同 ID 同内容返回原操作 |
| `POST` | `/api/queue/replay` | 按依赖顺序重放； body 可带 `retryFailed`、`entryId`、`stageId` |
| `POST` | `/api/queue/pause` | `{"operationIds":[],"groupIds":[]}` |
| `POST` | `/api/queue/resume` | 恢复指定操作或组 |
| `POST` | `/api/queue/discard` | 放弃指定操作或组；依赖者进入阻塞/失效视图 |
| `POST` | `/api/groups/{id}/pause|resume|discard` | 分组快捷控制 |
| `POST` | `/api/operations/{id}/retry` | 失败/阻塞操作重新入队并触发一轮重放 |
| `POST` | `/api/operations/{id}/rebase` | 从 Mock 获取当前版本并绑定 `BaseVersion`，然后重放 |
| `GET` | `/api/audit?limit=200` | 读取只增审计 JSONL |
| `POST` | `/api/audit/events` | 写入界面阶段、卸载、晚到结果等审计事件 |
| `GET` | `/mock/state` | 内嵌 Mock 的记录、身份账本、尝试次数和超时策略 |
| `POST` | `/mock/control/timeout-once` | 注入下一次指定操作的一次性超时 |
| `POST` | `/mock/reset` | 重置内嵌 Mock 内存状态 |

独立 Mock Server 的根路由包括 `POST /changes/replay`、`GET /records/{id}`、
`POST /control/timeout-once`、`POST /reset` 和 `GET /state`；队列 HTTP 客户端
`internal/mockbackend/client.go` 与该契约一致。

## 本地数据布局

```text
<data-dir>/
├── queue-state.json   # 队列、分组、操作状态、失败原因、回执、检查点；临时文件 + rename 原子替换
└── audit.jsonl        # 只增审计；每次 append 后 fsync
```

快照写入顺序为：写同目录临时文件 → `Write` → `Sync` 文件 → `Close` →
`Rename` 覆盖 `queue-state.json` → `Sync` 目录。API 返回的 `disk` 回执包含
绝对路径、字节数、SHA-256、保存时间和 `synced:true`；控制台只有拿到该回执且
本轮没有剩余失败/阻塞项时才显示“离线变环节完成”。

## 演示叙事

启动主服务并点击“重放队列”后，种子数据会展示：

- `g-demo-customer`：新增客户 v1 → 改手机号 v2 → 改备注 v3 →
  `op-demo-timeout-edit` 首次注入 40ms 超时、队列重试后写入 v4 → 删除客户 v5；
  其后的 `op-demo-stale-after-delete` 被标记 `stale_after_delete`，不会调用后端。
- `g-demo-order`：独立订单新增与编辑，验证分支顺序和隔离。
- `g-demo-invoice`：基于旧版本 `baseVersion=1` 编辑当前 v3 发票，保留
  `version_conflict/currentVersion=3`；在界面点击“版本对齐”后按 v3 重放成功。
- `g-demo-manual`：初始暂停的独立分支；点击“恢复组”后只重放该分支。
- “不同入口并行处理”面板：入口 A/B 发起真实重放，入口 C 返回 1.2s 延迟结果；
  在结果返回前点击“卸载环节”，晚到结果只出现在审计中，卡片显示 audit-only。

## 测试

```sh
go test ./... -count=1
go test -race ./... -count=1
node --test web/test/stage.test.mjs
```

Go 测试覆盖持久化、Mock 版本比较/超时/HTTP 映射、拓扑顺序、分组隔离、
放弃隔离、删除后失效、重启恢复、检查点、超时重试、Rebase、HTTP 契约和并发重放。
Node 测试覆盖卸载晚到结果 audit-only、挂载结果接收和磁盘回执完成条件。
