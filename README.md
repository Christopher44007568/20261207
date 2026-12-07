# 离线缓存清理预览器（Cache Cleanup Previewer）

使用 Go 标准库构建的数据服务与原生 Web 预览器。它把离线缓存对象分为
**文档、缩略图、日志、草稿**四类，并按重建成本输出可预期的 JSON 接口；
用户勾选后先看到空间收益和受影响离线功能，确认后再执行清理。执行失败会
恢复缓存索引，页面离开或旧会话失效后的响应不会写入界面。

## 快速开始

```bash
go run ./cmd/cachepreviewd -addr 127.0.0.1:8080 -web web
```

打开 <http://127.0.0.1:8080> 即可使用预览器。默认种子数据包含：

- 文档：高重建成本，需重新下载或同步；
- 缩略图：中重建成本，可由本地资料重新生成；
- 日志：低重建成本，可自动重建；
- 草稿：低重建成本，但可能包含用户未提交内容，因此仍明确展示离线影响；
- 使用中对象、共享对象和共享对象的在用副本不会进入可清理选择。

故障回滚演示：

```bash
go run ./cmd/cachepreviewd -addr 127.0.0.1:8081 -web web -inject-fail-on log-1
```

在页面勾选 `doc-1` 与 `log-1` 后确认，服务会在删除 `log-1` 时注入失败，
返回 HTTP `409`、`status:"rolled_back"` 和 `failure.indexRestored:true`；
重新扫描可看到全部种子对象仍在。

## 验证

```bash
go vet ./...
go test -race ./... -count=1
node --check web/app.js
bash scripts/e2e_check.sh
```

`scripts/e2e_check.sh` 会运行 Go 测试、构建服务，并黑盒验证扫描、勾选汇总、
共享副本部分清除、成功清理、stale 410、v1 导入重算和失败回滚。

## 目录结构

```text
cmd/cachepreviewd/main.go          # HTTP 服务入口、标志位、种子数据、故障注入
internal/cachepreview/types.go     # 稳定接口结构与明确状态枚举
internal/cachepreview/store.go     # 线程安全缓存索引、快照、恢复、删除钩子
internal/cachepreview/preview.go   # 四分类、重建成本、汇总、勾选过滤与排序
internal/cachepreview/cleanup.go   # 事务式清理与失败回滚
internal/cachepreview/import.go    # v1 旧数据迁移 / v2 重放并统一重算
internal/cachepreview/manager.go   # 预览会话、stale 状态和执行编排
internal/httpapi/server.go         # 统一信封、路由、错误码、静态资源
internal/httpapi/handlers.go       # API 处理器
internal/httpapi/static.go         # 磁盘 web/ 或 go:embed 内嵌界面
web/index.html                     # 预览器页面结构
web/styles.css                     # 响应式样式与状态徽章
web/app.js                         # 勾选汇总、执行、导入、代次/序号守卫
web/assets.go                      # go:embed 前端资源
scripts/e2e_check.sh               # 端到端回归脚本
```

## HTTP API

所有接口使用统一信封：

```json
{ "ok": true, "status": "ready", "data": { } }
```

错误响应为：

```json
{ "ok": false, "status": "stale", "error": { "code": "stale_preview", "message": "..." } }
```

| 方法与路径 | 说明 |
| --- | --- |
| `GET /healthz` | 健康检查 |
| `POST /api/previews` | 从当前缓存索引扫描并创建 `schemaVersion: 2` 预览，返回 `ready` |
| `GET /api/previews/{id}` | 读取会话；成功/回滚后返回 `{ "Preview": ..., "Report": ... }`；stale 返回 410 |
| `PUT /api/previews/{id}/selection` | 提交勾选 ID，返回重算后的 `selection` 与 `selectionSummary` |
| `POST /api/previews/{id}/execute` | 执行清理；成功返回 200 报告，失败回滚后返回 409 `rolled_back` |
| `POST /api/previews/{id}/stale` | 页面离开时使预览会话失效，后续读写返回 410 |
| `POST /api/imports` | 导入/重放旧数据，请求体为 `{"payload": <v1 或 v2 JSON>}` |

核心预览结构：

```json
{
  "schemaVersion": 2,
  "previewId": "pv-xxxxxxxxxxxxxxxx",
  "status": "ready",
  "entries": [
    {
      "id": "team-manual",
      "kind": "document",
      "sizeBytes": 1250000,
      "sharedWith": ["reader-a", "reader-b"],
      "offlineFeature": "离线阅读：团队共享手册（双副本）",
      "rebuildCost": "high",
      "status": "shared_copy",
      "copies": [
        { "id": "team-manual-used-copy", "sizeBytes": 800000, "usedBy": ["reader-a"], "status": "in_use" },
        { "id": "team-manual-free-copy", "sizeBytes": 450000, "status": "eligible" }
      ]
    }
  ],
  "categories": [
    { "kind": "document", "rebuildCost": "high", "count": 5, "sizeBytes": 10650000, "offlineImpact": ["..."] }
  ],
  "selection": ["team-manual"],
  "selectionSummary": {
    "selectedCount": 1,
    "reclaimableBytes": 450000,
    "affectedFeatures": ["离线阅读：团队共享手册（双副本）"],
    "blockedIds": [],
    "removableCopyIds": ["team-manual-free-copy"]
  }
}
```

## 关键语义

- **重建成本分类**：文档默认 `high`，缩略图默认 `medium`，日志和草稿默认 `low`；每个条目都返回明确 `rebuildCost`。
- **先预览后执行**：勾选接口只计算 `reclaimableBytes`、`affectedFeatures` 和 `blockedIds`，不会删除缓存。
- **使用中对象不可清理**：`UsedBy` 非空的对象状态为 `in_use`；即使请求中包含其 ID，也会进入 `blockedIds`，不会成为执行目标。
- **共享对象只清空闲副本**：没有显式副本信息的共享项保守标记为 `shared_kept`；带 `Copies` 的共享对象只把 `UsedBy` 为空的副本加入 `removableCopyIds` 和删除目标，在用副本保留。
- **失败保留原缓存**：执行前深拷贝索引快照；任一删除失败都调用 `Restore`，报告 `rolledBack=true`、`reclaimedBytes=0`、`removedIds=[]` 和 `failure.indexRestored=true`。
- **离开页面后的响应不生效**：后端 stale 会话对 GET/选择/执行返回 410；前端维护单调 `generation` 和勾选请求序号，过期响应只丢弃，不渲染、不触发结果更新；`pagehide` 还会发送 stale beacon。
- **旧数据导入与真实规则一致**：v1 的 `type/bytes/sharedRefs/activeRefs/checked` 先迁移为内部记录，再调用与实时扫描相同的 `BuildPreview` 和 `ApplySelection`；v2 重放也会重新规范化，避免旧界面或篡改数据展示与真实结果不同的状态。

## 说明

服务使用内存确定性索引和种子数据，适合本地回放、接口契约验证和 UI 自动化；
删除钩子 `-inject-fail-on` 仅用于演示回滚，不会影响正常运行。项目仅依赖 Go
标准库，前端为原生 HTML/CSS/JavaScript，无需 npm 构建。
