# Shadow DOM 主题部件编辑器

通过 CSS `::part()` 与自定义属性（CSS custom properties）为多层 Shadow DOM
中的按钮、输入框和弹出层换肤。主题只能命中组件**显式暴露**的部件和自定义属性，
未暴露的内部节点在所有主题下都不可被覆盖。

## 架构

三层 Shadow DOM，组件之间只通过 `part` / `exportparts` 显式打通：

- `web/js/components/ui-button.js` — 最内层按钮（closed shadow root），仅暴露 `button`
- `web/js/components/ui-input.js` — 暴露 `input` 与 `input-label`，包裹节点不暴露
- `web/js/components/ui-popover.js` — 第二层，嵌套 `ui-button`，用 `exportparts`
  仅转发为 `popup-button`，面板暴露 `popup-panel`
- `web/js/components/demo-app.js` — 最外层（第三层），再次用 `exportparts`
  显式转发全部允许的部件；`data-private` 内部节点没有任何 part，主题永远无法命中

生成的样式表只包含两类选择器：`:root { --… }` 与 `demo-app::part(<part>)[:state]`，
不产出任何后代选择器、`:host`、`::slotted` 或穿透组合器，因此切换主题不能越过
shadow 边界接触内部节点。

前端纯逻辑模块（`web/js/schema.js`、`validate.js`、`merge.js`、`css.js`、
`session.js`）与 Go 端 `internal/theme` 使用同一份白名单语义。

## 运行

```bash
go run ./cmd/themedev -addr :8080
# 打开 http://localhost:8080
```

静态资源通过 `assets.go` 的 `go:embed` 内嵌，二进制与工作目录无关。

## HTTP 约定字段

所有 `/api/*` 响应都是同一个信封（`internal/server/envelope.go`）：

| 字段 | 含义 |
| --- | --- |
| `ok` | 是否成功；只有 `ok:true` 才允许在 UI 上显示成功 |
| `requestId` | 回显客户端请求 ID |
| `cancelled` | 请求是否在提交前被取消 |
| `data` | 成功载荷（`theme`、`css`、`issues` 等） |
| `error` | 机器可读失败码，成功时为空 |
| `message` | 可读失败说明 |
| `issues` | 422 校验失败时的逐条问题 `{path, code, message}` |

端点：

- `GET  /api/theme` — 当前主题
- `GET  /api/theme/css` — 当前主题合并默认值后生成的 CSS
- `POST /api/theme/validate` — 只校验不落库
- `POST /api/theme/import` — 校验通过才原子替换；失败保留旧主题，返回 422
- `GET  /api/presets/{name}` — 内置预设（default/sunset/forest）
- `POST /api/save` — 模拟远程保存，随请求 context 可独立取消，`fail:true` 模拟失败回执

## 关键行为

- **未支持样式回退默认值**：主题先与 `DefaultTheme` 合并，未覆盖的声明保留组件默认值。
- **导入失败保留旧主题**：解析失败、前端校验失败、服务端 422 三条路径都回滚到旧主题。
- **禁用/焦点/悬停分别验证**：`hover`、`focus`、`disabled` 是独立白名单状态，
  不支持某状态的部件会得到 `state_not_supported`。
- **两个视图同步**：表单视图与 JSON 视图双向同步；`SessionController` 为每次异步
  流程生成会话号，旧会话回调发现自己已过期就直接丢弃，不覆盖当前主题部件内容。
- **失败回执不显示成功**：保存失败、取消、校验失败都走 `ok:false` 分支，
  UI 只有在 `ok:true` 时显示成功文案。
- **请求可独立取消**：每个保存请求持有独立 `AbortController`；Go 端
  `simulateSave` 监听各自的 `ctx.Done()`，取消一个请求不影响其他并发请求。

## 测试

```bash
go test ./... -race -count=1       # Go 单元/处理器测试（含取消竞态）
cd web && npm test                  # Node 内置测试运行器（纯逻辑，8 个用例）
bash web/test/run-browser-e2e.sh    # 无头 Chromium CDP 端到端（8 项真实 DOM 断言）
```

E2E 通过 DevTools Protocol 直接驱动本机 Chromium，无需 npm 依赖；它会随机选择
空闲端口启动 Go 服务器并在结束后清理。
