# 分页缓存版本管理器 · Go 回放响应服务

用 Go 标准库实现的「分页缓存版本管理器」HTTP 响应服务：按**业务标识（bizId）**返回确定性样例，便于在本地回放分页缓存的版本、过期、选择性失效、回溯提示、批次确认与检查点回退等完整语义。无第三方依赖，`go test ./...` 即可验证全部行为。

## 需求与实现对照

| 需求 | 实现位置 | 验证 |
| --- | --- | --- |
| 按业务标识返回样例，便于回放 | `internal/pcvm/sample.go`（内嵌 `testdata/samples/*.json`）、`GET /api/samples/{bizId}` 与 `/api/replay/{bizId}` | `TestEmbeddedSamplesLoadAndPaginate`、`TestHTTPReplayNarrative`、`scripts/replay.sh` |
| 带版本和过期时间的本地分页缓存 | `internal/pcvm/cache.go` 的 `Entry{DataVersion, CachedAt, ExpiresAt, Revision}`，按 `biz|filterKey|page|pageSize` 存修订历史 | `TestEntryRecordsVersionAndExpiry` |
| 筛选/数据版本变化只失效受影响页 | `Selector` 作用域匹配 + `MarkStaleKeys`；版本推进按 `Affected PageRef` 更新页级版本 | `TestFilterChangeInvalidatesOnlyRelatedPages`、`TestDataVersionChangeInvalidatesOnlyAffectedPages` |
| 回溯已访问页优先显示缓存并提示新版本 | `Manager.Visit` 缓存优先；`CacheVisit.UpdateAvailable/MaybeUpdate/Reasons` | `TestBackNavigationCacheFirstAndVersionReplacementNoMix`、回放第 5 步 |
| 筛选变化只失效相关页 | 缓存键含规范化筛选签名；`POST /api/cache/invalidate` 按 `filterKey`/`pages` 精确标记 | `TestFilterChangeInvalidatesOnlyRelatedPages` |
| 新老版本替换不混入旧页 | 每次 `Put` 新增不可变修订，旧修订保留；`Revalidate` 只写新修订 | `TestBackNavigationCacheFirstAndVersionReplacementNoMix`（断言 v1/v2 修订各自内容） |
| 清理缓存不删除当前页草稿 | `DraftStore` 与 `PageCache` 完全隔离；`ClearCache` 只删页缓存并返回保留草稿数 | `TestClearCachePreservesDraft`、回放第 9 步 |
| 批量多条版本记录在回执到达前保持未确认 | `BatchManager`：批次与条目初始 `pending`，`DeliverReceipt` 后才 `confirmed`（幂等/回执校验） | `TestBatchVersionsStayPendingUntilReceipt`、回放第 10 步 |
| 回退旧检查点只隐藏不符合条件的记录 | `CheckpointStore` + `ApplyCheckpoint` 视图遮罩，返回 `visible/hidden`，缓存快照不变 | `TestCheckpointRollbackOnlyHidesNonMatching`、回放第 8 步、控制台 ⑥ |

## 目录结构

```
go.mod                          # module pcvm，仅标准库
main.go                         # 服务入口：标志位、优雅关闭、内嵌 web 控制台
main_test.go                    # 内嵌控制台冒烟测试
internal/pcvm/
  model.go                      # 业务标识、筛选规范化、分页请求、选择器、时钟
  cache.go                      # 版本化分页缓存（修订历史 + TTL + 选择性失效）
  versions.go                   # 业务/页级数据版本注册表
  draft.go                      # 草稿存储（与缓存隔离）
  batch.go                      # 批量版本记录与提交回执状态机
  checkpoint.go                 # 检查点、活动回退目标与记录遮罩
  sample.go                     # 样例模型、内嵌夹具加载、筛选/分页数据源
  manager.go                    # 编排：缓存优先访问、重新校验、版本推进、清理
  server.go / server_ops.go     # HTTP 路由与 JSON 处理器
  *_test.go                     # 领域语义测试 + HTTP 端到端叙事测试
  testdata/samples/             # order-page / invoice-page / ticket-page 回放样例
web/index.html                  # 单文件回放控制台（go:embed 进二进制）
scripts/replay.sh               # 38 项断言的端到端回放脚本（curl + jq）
```

## 快速开始

```bash
go test ./... -race          # 全量测试（含竞态检测）
go run . -addr :8080         # 启动服务，打开 http://127.0.0.1:8080 用控制台回放
```

可用标志：`-addr`（默认 `:8080`，也可用 `PCVM_ADDR`）、`-ttl`（缓存过期时间，默认 5m）。

## 回放方式

一键端到端回放（需要 `curl` 与 `jq`）：

```bash
go run . -addr :18080 &          # 或 ./pcvm -addr :18080
BASE=http://127.0.0.1:18080 bash scripts/replay.sh
```

脚本按 `order-page` 样例走完整叙事并做 38 项断言：重置 v1 → 首次回源 → 缓存命中 → 推进 v2（只失效第 1 页）→ 回溯显示 v1 缓存与新版本提示 → 重新校验产生 v2 修订且旧修订保留 → 筛选作用域失效 → 检查点回退遮罩 → 清缓存后草稿仍在 → 批次回执前后状态 → 400/404 错误路径。其他业务可用 `BIZ=invoice-page BASE=... bash scripts/replay.sh`（脚本内版本断言针对 order-page，通用步骤可手工对照）。

也可以直接打开浏览器访问服务根路径，使用内嵌控制台逐按钮体验同一套流程。

## HTTP API

样例与回放：

- `GET /healthz` 健康检查
- `GET /api/biz` 业务标识列表（含筛选字段、版本元数据）
- `GET /api/samples/{bizId}`、`GET /api/replay/{bizId}` 返回该业务的完整样例场景
- `GET /api/pages?biz=order-page&page=1&page_size=5&filter={"status":"paid"}&checkpoint=<id>&revalidate=1`
  - 不带 `revalidate`：缓存优先；命中缓存时返回 `cache` 元信息（`state`、`revision`、`cachedDataVersion`、`scopeDataVersion`、`expired`、`updateAvailable`、`maybeUpdate`、`reasons`）
  - `revalidate=1` 或 `POST /api/pages/revalidate`：回源当前数据版本并写入**新修订**

版本与失效：

- `POST /api/versions/reset` `{"bizId":"order-page","version":1}` 回放重置（清该业务缓存与版本状态）
- `POST /api/versions/advance` `{"bizId":"order-page","version":2,"affected":[{"page":1,"pageSize":5}],"all":false}` 推进数据版本并只失效匹配页
- `POST /api/cache/invalidate` `{"selector":{"bizId":"order-page","filterKey":"{\"status\":\"paid\"}","pages":[{"page":1}]},"reason":"filter_changed","hard":false}`
  - 默认 `hard:false` 只把匹配当前修订标记为 stale（仍可缓存优先展示并提示）；`hard:true` 物理删除槽位
- `POST /api/cache/clear` `{"bizId":"order-page"}` 清空页缓存（草稿不受影响）
- `GET /api/cache` 缓存条目摘要（键、修订号、数据版本、过期时间、stale 原因、修订数）

草稿：

- `PUT /api/drafts` `{"bizId":"order-page","filter":{"conditions":{}},"page":2,"content":"..."}`
- `GET /api/drafts?biz=order-page&page=2`（筛选条件可用 `filter.键=值` 或 `filter=<JSON>`）
- `DELETE /api/drafts?biz=...&page=...`

批量缓存版本：

- `POST /api/batches` `{"bizId":"order-page","records":[{"id":"CV-1","page":1,"dataVersion":2}]}` → 201，批次与条目均为 `pending`
- `GET /api/batches/{id}`、`GET /api/batches?biz=order-page`
- `POST /api/batches/{id}/receipt` `{"receiptId":"receipt-..."}` → 回执到达后整批 `confirmed`；重复同回执幂等，不同回执返回 400

检查点：

- `POST /api/checkpoints` `{"bizId":"order-page","name":"旧检查点·已支付(v1)","conditions":{"status":"paid"},"dataVersion":1}`
- `GET /api/checkpoints?biz=order-page`（样例自带预置检查点，如 `cp-order-paid-v1`）
- `POST /api/checkpoints/{id}/rollback` 设为该业务活动视图；随后 `/api/pages` 自动应用遮罩，也可用 `checkpoint=` 单次指定
- `POST /api/checkpoints/clear` `{"bizId":"order-page"}` 取消活动检查点

## 样例数据约定

每个 `testdata/samples/<bizId>.json` 描述一个可回放场景：`filters`（枚举/文本筛选）、`versions[]`（每个数据版本的全量记录与 `changedPages`）、`batchRecords[]`（批量版本记录模板）、`checkpoints[]`（预置旧检查点）。数据源对记录按 ID 排序后做等值/关键词筛选与确定性分页，因此同一请求永远返回同一样例页，适合回放与测试断言。

## 关键语义说明

- **两套陈旧信号**：TTL 到期产生 `expired/maybeUpdate`；页级版本号落后于已知数据版本或缓存被显式失效产生 `updateAvailable`。版本推进只更新 `affected` 页作用域的页级版本，未受影响页保持 fresh。
- **修订不可变**：页键下保留全部历史修订；新版本通过 `Put` 追加修订并把旧当前修订标记 `superseded`，从不原地改写。检查点可按 `dataVersion` 钉住旧修订展示。
- **失效不等于删除展示快照**：选择性失效默认是 stale 标记，配合缓存优先实现「先看旧页 + 提示可能更新」；只有显式 `hard` 失效或 `clear` 才删除槽位。检查点回退只做视图遮罩，不触碰缓存。
- **草稿隔离**：草稿独立存储，键为 `biz|filterKey|pPage|s0`，任何缓存清理路径都不会删除它。
- **批次确认状态机**：`pending → confirmed` 只能由提交回执驱动；回执前 `UnconfirmedRecords` 与批次查询都反映未确认状态。

## 测试

```bash
go test ./...            # 单元 + HTTP 端到端 + 内嵌控制台冒烟
go test -race ./...      # 竞态检测
go vet ./...
```

测试使用可注入 `FakeClock` 与内存样例，覆盖上述全部语义；`scripts/replay.sh` 则对运行中的真实 HTTP 服务做黑盒回放。
