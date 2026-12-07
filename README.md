# 声明式 Shadow DOM / 脚本挂载可切换内容组件

同一个内容卡片可以在**声明式 Shadow DOM（DSD）**与**脚本挂载 Shadow Root**
两种模式间切换，并保证两种模式的事件、样式隔离与焦点行为完全一致。

## 运行

```bash
go run ./cmd/server          # 默认 :8080，可用 ADDR=:18080 覆盖
npm test                     # 前端纯逻辑 + 组件生命周期测试（Node 内置 test runner）
go test ./...                # Go 数据服务测试
```

真实服务集成冒烟（先启动服务）：

```bash
ADDR=:18080 go run ./cmd/server &
npm run test:live
```

## 目录

- `cmd/server`：HTTP 入口，静态资源通过 `go:embed` 打入单一二进制。
- `internal/content`：样例数据与**请求身份保持**（只复制请求头，不生成新身份）。
- `internal/server`：路由、日志、DSD HTML 片段模板。
- `web/js`：原生 ES 模块组件，无框架、无运行时依赖。
- `test/web`：Node 内置测试运行器 + 最小 DOM 桩，无需浏览器。

## 数据服务与身份

- `GET /api/content`：返回脚本模式消费的 JSON 样例数据，响应体回显
  `X-Request-Id`、`X-User-Id`、`X-Session-Id` 与 User-Agent。
- `GET /api/content/declarative`：返回含
  `<template shadowrootmode="open">` 的声明式片段，片段内嵌
  `<script type="application/json" data-part="recoverable-payload">`，
  并通过响应头回显身份。
- 服务端从不自行生成身份；请求未带头时对应字段保持为空。

## 模式决策与降级

特征检测位于 `web/js/mode-engine.js`（检测
`HTMLTemplateElement.prototype.shadowRootMode`），演示页可用复选框模拟
“浏览器不支持 DSD”。

- 支持 DSD：浏览器消费 `<template shadowrootmode>` 原生生成 Shadow Root，
  组件只做**水合**（绑定事件、填充数据），不二次渲染。
- 不支持 DSD：模板被跳过，组件从可恢复载荷脚本读取样例数据，通过脚本路径
  挂载 Shadow Root；全过程发出 `content:recovery` 的 `skipped` 与
  `recovered` 两个阶段事件。被跳过的模板与载荷在恢复完成前始终保留在 DOM
  中，处于可恢复状态。
- 载荷缓存按 `cacheKey` 复用，模式重建不会重复请求或重复渲染内容。

## 一致性保证

- **事件**：两种模式共用 `card-builder.js` 的同一套委托绑定，对外抛出
  `content:ready`、`content:modechange`、`content:input`、
  `content:submit`、`content:recovery`、`content:error`。
- **样式隔离**：两种模式都在 Shadow Root 内加载同一份 `styles/card.css`，
  页面样式 `styles/demo.css` 无法穿透边界。
- **焦点**：切换前通过 `snapshotState` 记录字段值、焦点所在 `data-part`
  与光标选区，新 Root 构建完成后 `restoreState` 还原焦点与选区。
- **草稿**：输入实时写入 `DraftStore`（localStorage，异常时降级内存），
  切换或重建后按 `draftKey` 恢复。

## 切换、回滚与可恢复状态

`switchMode` 在**分离的克隆挂载点**上构建新版本，成功后才替换正在展示的
挂载点；构建失败则丢弃克隆，保留最近可用版本并发出带 `rollback: true` 的
`content:error`，宿主标记 `data-rollback="true"`。用户不会看到空白卡片或
重复内容，草稿与焦点不丢失。
