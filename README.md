# 离线审批材料打包队列（offlinepack）

使用 Go 标准库实现的本地离线审批材料队列服务。它把文档、附件和审批说明按
`材料 ID + 版本` 的引用关系组织成可排序、可校验、可导出的队列，并通过结构化
模拟数据向离线审环节返回元数据和异常样本。

## 验收行为

- 审批说明精确引用附件版本；调整队列顺序只改 `queue.order`，不改任何引用。
- 单个附件读取失败只把对应队列项标记为 `failed`，其他健康项仍进入包内清单。
- 同一 `materialId@version` 被多个审批说明引用时，清单和 ZIP 物理文件只保留一份。
- 导出任务支持取消；取消后队列和校验记录保留，`tmp/builds/<build-id>` 暂存资源删除。
- 恢复时跳过已处理项，从顺序中第一个未完成/失败项继续。
- 替换材料会新增不可变版本，并只重新校验引用该材料的审批说明。
- 过期文件移动到 `history/YYYYMMDD/` 并写入历史清单，不做静默删除。
- 未确认、过期、归档、版本不匹配或读取失败的材料不会进入完成包。
- 每次校验、替换重校验、取消和打包完成都追加到 `state/queue-state.json` 的记录中。

## 快速运行

```sh
go test -race ./...
go run ./cmd/offline-pack -addr 127.0.0.1:18042 -data-dir ./offline-data
```

也可以直接执行一次命令行导出：

```sh
go run ./cmd/offline-pack export --data-dir ./offline-data
```

若默认端口被其他本地服务占用，使用 `-addr 127.0.0.1:<空闲端口>` 覆盖即可；
自动化测试通过 `httptest` 随机端口启动，不依赖固定端口。

服务启动时若数据目录为空，会自动写入 6 个队列项的模拟数据，覆盖健康共享引用、
附件读取失败、未确认材料和过期材料四类场景。

## HTTP API

| 方法与路径 | 作用 |
| --- | --- |
| `GET /healthz` | 健康检查 |
| `GET /api/offline-review` | 离线审环节结构化模拟数据、引用图、元数据和故障样本 |
| `GET /api/queue` | 获取持久化队列、顺序和每项状态 |
| `POST /api/queue/reorder` | 按完整 `{"order":["qi-..."]}` 调整顺序，不修改版本引用 |
| `GET /api/records` | 获取只增校验/审计记录 |
| `POST /api/validate` | 校验全部审批说明；可传 `{"instructionId":"ins-1"}` |
| `POST /api/materials/{id}/replace` | 替换材料并只重校验依赖它的审批说明 |
| `POST /api/history/archive-expired` | 将过期版本移入历史区并刷新相关校验 |
| `GET /api/history` | 查看历史归档清单 |
| `POST /api/exports` | 创建导出构建和异步任务，返回 `job.id`、`build.id` |
| `GET /api/jobs/{jobId}` | 轮询导出任务状态和结果 |
| `POST /api/jobs/{jobId}/cancel` | 取消导出并释放暂存资源 |
| `POST /api/builds/{buildId}/resume` | 从该构建的未完成项继续处理并最终打包 |
| `POST /api/builds/{buildId}/cancel` | 取消指定构建的活动任务 |
| `GET /api/builds/{buildId}` | 查看构建、清单摘要和产物路径 |
| `GET /api/builds/{buildId}/download` | 下载生成的 ZIP 包 |

示例：

```sh
curl -s http://127.0.0.1:18042/api/offline-review | jq .
curl -s -X POST http://127.0.0.1:18042/api/queue/reorder \
  -H 'Content-Type: application/json' \
  -d '{"order":["qi-id","qi-contract","qi-request","qi-evidence","qi-pending","qi-expired"]}'
curl -s -X POST http://127.0.0.1:18042/api/exports -H 'Content-Type: application/json' -d '{}'
```

## 本地数据布局

```text
offline-data/
├── state/queue-state.json       # 队列、材料版本、说明、记录、历史和构建状态
├── materials/<material-id>/vN.. # 不可变材料版本文件
├── instructions/<instruction>.md
├── history/YYYYMMDD/            # 过期文件的明确历史区
│   └── manifest.json
├── tmp/builds/<build-id>/package# 导出暂存区；取消或完成后清理
└── exports/<build-id>.zip       # 最终导出包
```

ZIP 内包含根级 `manifest.json`、按队列顺序命名的审批说明，以及内容寻址风格的
`materials/<material-id>-v<version>-<hash12><ext>`。清单中的 `references` 按
`materialId@vN` 去重，并通过 `usedBy` 记录被哪些审批说明共享。

## 测试

```sh
go test -race ./...
go vet ./...
```

关键测试文件：

- `reorder_test.go`：排序后顺序生效且版本引用不变，排除未完成材料。
- `resume_test.go`：附件失败隔离、修复后从失败项恢复、最终包和暂存清理。
- `cancel_test.go`：取消后队列/记录保留、临时目录清空、可再次导出。
- `replacement_test.go`：替换只触发依赖说明重校验，旧版本和引用保留。
- `history_test.go`：过期文件移动到历史区、内容一致且重复归档幂等。
- `dedup_test.go`：连续两次打包的引用和 ZIP 物理文件均不重复。
- `server_test.go`、`server_cancel_test.go`：HTTP 契约、异步任务、下载和取消。
