# 多面板工作区 · Multi-panel Workspace

可拖拽分屏、折叠和切换布局的工作区，配有 Go 数据服务。布局按
`设备 / 任务模式 / 断点` 三元组独立记忆；并发写入、过滤响应和环节尝试都有
明确的版本边界，不会静默覆盖或吸收旧数据。

## 运行

```bash
go run ./cmd/workspace -addr 127.0.0.1:8080 -web web
# 打开 http://127.0.0.1:8080/
```

可用环境变量 `ADDR`、`WEB_DIR` 替代参数。无前端构建步骤，也不依赖第三方库。

## 测试

```bash
go test -race ./...   # Go 布局、冲突、环节代次、请求级响应字段
npm test              # Node 内置测试：布局记忆、折叠、过滤、冲突、迟到数据
```

## 需求对照

| 需求 | 实现 |
| --- | --- |
| 分屏、折叠、切换横向/纵向布局 | `web/js/layout-core.js`、`web/js/panel-view.js` |
| 设备、任务模式、断点分别记忆 | `profileKey()` 与 `LayoutRepository` 的独立 storage key |
| 修改一个断点不覆盖其他断点 | 保存只写当前 profile key；Go `LayoutStore` 也按 profile 分表 |
| 刷新恢复滚动和原焦点 | 滚动写入每个面板的 `scroll`，焦点写入 `activePanel/focus`；启动时恢复 |
| 折叠后焦点回到标题 | `setCollapsed()` 将焦点设为 `<panel>-heading`；标题本身可见且可聚焦 |
| 刷新恢复折叠前尺寸与滚动 | 折叠只改变 `collapsed`，不修改 `size/scroll` |
| 无法容纳时整体滚动而非重叠 | `.workspace-scroll` 负责整体滚动，面板 `flex` 不收缩并保有最小尺寸 |
| 过滤变化后恢复布局记忆 | 过滤只替换列表数据，不重建尺寸、滚动、方向或折叠状态 |
| 并发冲突不静默选版本 | PUT 携带 `expectedRevision`；不匹配返回 `409`，同时返回服务器版本和草稿 |
| 失败步骤后旧尝试迟到数据不吸收 | 失败关闭当前 attempt；重新打开生成新 epoch；旧 `attemptId` 只进拒收审计 |
| Go 服务输出约定且只作用于当前请求 | 每个响应带独立 `requestId`、`apiVersion`、当前 `scope`；无共享响应状态 |

## 页面操作

- 拖动面板间分隔条，或用分隔条上的方向键调整相邻面板尺寸。
- `设备 / 任务模式 / 断点` 切换会载入对应 profile；窗口跨断点时自动切换，
  但不会把变更写回其他断点。
- 折叠按钮保留尺寸与滚动；焦点落到面板标题。展开时恢复滚动。
- `均衡 / 画布优先 / 检查优先` 和横向/纵向按钮只更新当前 profile。
- “模拟并发写入”同时提交两个相同 revision 的草稿。一个成功，另一个得到
  `409`；页面并排显示服务器版本与当前草稿，必须点击明确选择。
- “打开环节 → 使步骤失败 → 重新打开 → 模拟迟到数据”演示旧尝试迟到数据被拒。

## HTTP 契约

所有 API 响应：

```json
{
  "requestId": "req-...",
  "apiVersion": "workspace.panels.v1",
  "scope": { "device": "desktop", "taskMode": "authoring", "breakpoint": "wide" },
  "data": {}
}
```

错误响应在相同请求级字段下带 `error.code / error.message / error.details`。
`requestId` 同时写入 `X-Request-ID` 响应头。`scope` 与过滤结果由当前请求参数
生成，处理结束时不会留在跨请求的全局变量中。

- `GET /api/bootstrap?device=&taskMode=&breakpoint=&filter=`：当前 profile、
  revision、布局、面板描述与过滤结果。
- `PUT /api/layouts`：`{scope, expectedRevision, layout}`；成功递增 revision，
  冲突返回 `409 LAYOUT_REVISION_CONFLICT`。
- `POST /api/sessions`：打开多面板环节。
- `POST /api/sessions/{id}/fail`：`{attemptId, step}` 关闭当前尝试。
- `POST /api/sessions/{id}/reopen`：生成下一代 attempt。
- `POST /api/sessions/{id}/ingest`：只有当前 `attemptId` 可写入；
  旧尝试返回 `accepted:false, reason:"stale-attempt"`。

## 目录

- `cmd/workspace` — HTTP 进程入口。
- `internal/paneldata` — 布局 revision、profile 隔离、环节代次与拒收审计。
- `internal/server` — 请求级响应信封、API 与静态文件。
- `web/js/layout-core.js` — 尺寸、折叠、焦点、滚动、容纳判断的纯函数。
- `web/js/layout-repository.js` — 按 profile 隔离的 `localStorage` 记忆。
- `web/js/session-core.js` — 尝试代次与请求 generation 边界。
- `web/js/app.js` — DOM 装配、拖拽、自动保存、冲突选择与会话演示。
- `test/js` — Node 内置测试运行器用例。
