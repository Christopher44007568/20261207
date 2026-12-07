# JankLens · 交互卡顿归因器

把一次点击或键盘操作关联到输入延迟、长任务、布局偏移和后续渲染阶段。Go 标准库提供
可切换的 Mock API 与延迟响应，浏览器端负责捕获、分组隔离、轮次资源释放和人工确认。

## 运行

```bash
go run .
# 默认 http://localhost:8080

PORT=3000 go run .
```

无需 Node.js 或外部 Go 模块。页面与资源通过 `go:embed` 一起编译进二进制。

## 验收要点

- `null ≠ 0`：`Sample` 同时返回 `sampled` 与可为空的 `value`。采样缺失为
  `sampled:false, value:null`，真实零值为 `sampled:true, value:0`。
- 页面隔离：每个采样请求携带 `sessionId + pageId + generation`。切换页面会先释放当前轮，
  再冻结旧分组并请求新会话；判定不匹配的结果直接标记为迟到并丢弃。
- 单记录完整：结果对象同时包含 `inputLatencyMs`、`longTask`、`layoutShift`、`render`。
- 新会话重测：场景切换、页面切换、手动重测都会建立新会话，旧记录只进入只读隔离分组。
- 固定记录：结果首次写入后使用 `Object.freeze` 固化；服务端也对同一
  `sessionId/interactionId` 返回缓存结果，不覆盖首条样本。
- 资源释放：开始新一轮前 abort 旧请求并清理 timers、RAF 与 observer；迟到响应不能回写。
- 取消语义：取消会立即释放当前轮并把记录标记为 `canceled`；取消项不会进入待确认或完成列表。

## Mock 场景

| ID | 行为 | API 延迟 |
| --- | --- | --- |
| `steady` | 基线，长任务真实为 0 | 720 ms |
| `jank` | 214 ms 长任务后发生布局偏移 | 1.68 s |
| `shift` | 布局偏移主导，长任务较低 | 1.18 s |
| `missing` | 所有指标未采样并保持 null | 960 ms |
| `zero` | 所有指标采样成功且真实为 0 | 640 ms |
| `late` | 延迟约 4.8 秒，便于验证旧轮释放 | 4.8 s |

## API

- `GET /api/scenarios`：场景列表与当前选择。
- `POST /api/scenarios/select {scenarioId}`：切换场景。
- `POST /api/sessions {pageId, reason}`：建立带场景快照的隔离会话。
- `POST /api/interactions {...}`：延迟采样；同一会话/交互 ID 返回固定首条结果。
- `POST /api/interactions/cancel {sessionId, interactionId}`：取消等待中的采样。

页面切换后，使用旧 `pageId` 的迟到请求返回 `409 page_mismatch`；未知会话返回
`409 unknown_session`，服务端不会把旧指标写入新分组。

## 验证

```bash
go test ./...
go vet ./...
```

API 测试覆盖缺失值与零值序列化、固定结果不覆盖、页面代际隔离和取消释放。
