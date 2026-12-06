# 多窗口分类一致性审计器（Multi-Window Classification Consistency Auditor）

用 Go 标准库实现的本地 HTTP API，用于审计同一批本地记录在多个独立标签页/窗口中的分类结果，
展示各方选择与分歧，支持人工逐项裁定、显式合并、离线保留与失败重试回放。

## 设计原则

- **证据只追加、永不覆盖**：每个窗口的每次提交都按版本保留原始分类与证据；合并、裁定、筛选都不删除任何窗口的原始数据。
- **分歧显式化**：审计视图逐条列出每个窗口的选择、证据、版本与在线状态，自动标记 `disagreement`，不会自动合并。
- **第三窗口保护**：合并草稿创建后到达的分类不会静默覆盖草稿；提交合并时返回 `409 merge draft is stale`，并在窗口上记录 `stale_notices`。
- **离线保留最后确认版本**：窗口离线后其最后确认版本仍参与审计；重连时返回新增/未处理记录与陈旧通知，要求先核对。
- **批次隔离**：所有裁定按 `(batch_id, record_id)` 键控，切换批次后旧裁定不会套用。
- **筛选只改可见范围**：`category` / `disagreed` 筛选仅改变返回的记录集合，不会接受、拒绝或合并隐藏项；重新加载后原分歧与裁定原样可见。
- **可重试、可回放**：`Idempotency-Key` 在 HTTP 层缓存成功响应并重放；提交接口在领域层对相同载荷做版本级幂等；状态以原子 JSON 快照持久化，重启后回放同一结果。
- **取消合并无损**：取消草稿不触碰任何窗口提交、原始证据和未处理项。

## 目录结构

```
cmd/auditd/            服务入口（心跳巡检、快照路径、监听地址）
internal/store/        内存状态 + 原子 JSON 快照、互斥锁、数据模型
internal/service/      领域规则：提交回放、审计视图、裁定、合并草稿、离线/重连
internal/api/          net/http 路由、幂等中间件、JSON 处理器
```

## 运行

```bash
go run ./cmd/auditd -addr 127.0.0.1:8080 -state data/state.json
```

- `-state` 为空字符串时仅使用内存；默认每次变更后原子写入 JSON 快照（临时文件 + rename）。
- `-offline-timeout`（默认 90s）内无心跳的窗口会被巡检标记为离线，数据不丢失。

## API 摘要

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/v1/batches` | 创建批次与记录（支持 `Idempotency-Key`） |
| GET | `/v1/batches/{batchID}/audit?category=&disagreed=` | 审计视图；筛选仅影响可见性 |
| POST | `/v1/windows` | 注册分类窗口 |
| POST | `/v1/windows/{id}/heartbeat` | 心跳续期 |
| POST | `/v1/windows/{id}/offline` | 标记离线（保留最后确认版本） |
| POST | `/v1/windows/{id}/reconnect` | 重连核对：返回新增/未处理记录与陈旧通知 |
| POST | `/v1/windows/{id}/submissions` | 提交分类；相同载荷重放同一版本，不产生新版本 |
| GET | `/v1/windows/{id}/evidence/{recordID}` | 查看某窗口的原始证据 |
| POST | `/v1/batches/{id}/adjudications` | 逐项裁定：`accept` / `reject` / `restore` |
| POST | `/v1/batches/{id}/adjudications/bulk` | 显式记录 ID 列表的批量裁定（隐藏项不会被带入） |
| POST | `/v1/batches/{id}/records/{rid}/restore` | 恢复原分类，原分歧重新可见 |
| POST | `/v1/batches/{id}/merges` | 创建非破坏性合并草稿（冲突单列，不自动合并） |
| POST | `/v1/merges/{id}/commit` | 显式提交；草稿后有新分类则 `409` 拒绝 |
| POST | `/v1/merges/{id}/cancel` | 取消草稿，全部证据与未处理项保留 |

所有写接口均可带 `Idempotency-Key` 请求头；携带相同键的重试返回首次响应（`Idempotent-Replay: true`），
失败响应不缓存，允许修正后用同键重试。

## 测试

```bash
go test ./...
go test -race ./...
```

覆盖：双窗口分歧与证据保留、恢复原分类、提交重试回放、第三窗口晚到分类阻断合并、取消合并无损、
离线保留与重连核对、批次隔离、筛选不改变隐藏项状态、快照重启回放、HTTP 幂等键。
