# 键盘数据标注器（keyannot）

一个**只用键盘即可完成全部标注流程**的数据标注工作台：数字键快捷选标签、
方向键跳到下一条 / 退回上一条、`Shift+方向键` 框选范围、`Ctrl+Enter` 批量确认、
`Ctrl+Z` 撤销。本地联调由 **Go 标准库编写的接口桩**承担：它按可配置策略返回
成功与失败响应，所有记录只存在内存中，**不触发任何真实提交**。

前端为零第三方依赖的原生 ES Module（`web/`），后端为 Go 1.24 标准库
（`cmd/keyannot` + `internal/`），前端资源通过 `go:embed` 打包进二进制。

## 快速运行

```bash
# 在仓库根目录
go run ./cmd/keyannot -addr 127.0.0.1:18007
# 打开 http://127.0.0.1:18007/
```

也可以 `npm run server`（等价于 `go run ./cmd/keyannot`）。常用参数：

- `-addr 127.0.0.1:18007`：监听地址。
- `-stub-latency-ms 90`：桩单请求模拟延迟，调 0 可加速测试。
- `-stub-mode mixed`：初始故障策略 `mixed | fail-all | ok-all | custom`。

页面右上角“桩故障策略”下拉框可在会话中切换策略（`POST /api/v1/stub/config`），
用于演练“首批部分失败 → 切换策略 → `R` 续跑恢复”的完整链路。

## 测试与自检

```bash
go test -race ./...        # Go：桩策略、幂等、并发批处理、HTTP 端到端
npm test                   # Node 20+：模型/批量运行器/快捷键映射（node:test）
npm run e2e                # Playwright 真实键盘冒烟（自动构建并启动桩，60 项断言）
```

`npm run e2e` 需要本机有 Playwright 与 Chromium；脚本会优先使用
`PLAYWRIGHT_CHROMIUM` 或本机缓存的 Chromium，并在 `e2e/smoke.mjs` 中自动
构建二进制、起服务、跑键盘流程、截图到 `.runtime/e2e-final.png`、写出
`.runtime/e2e-smoke.json`。

## 键盘操作表

| 按键 | 动作 |
| --- | --- |
| `1`–`6` | 为当前样本选择对应标签（产品缺陷/功能建议/使用咨询/物流售后/表扬好评/其他） |
| `→` `↓` `J` `N` `Enter` | 跳到下一条 |
| `←` `↑` `K` `P` | 退回上一条 |
| `Shift+←/→/↑/↓` | 按当前队列顺序扩展选择范围（锚点保持） |
| `X` | 勾选 / 取消当前样本到批量范围 |
| `Ctrl+A` | 选择当前筛选/排序视图的全部样本 |
| `Ctrl+Enter`（或 `B`） | 批量确认**所选范围** |
| `R` | 失败后续跑：只重发失败项，复用已完成成功结果 |
| `Ctrl+Z`（或 `U`） | 撤销上一次标签修改：恢复原标签，并把队列位置带回该样本 |
| `?` / `F1` | 打开 / 关闭快捷键说明 |
| `Esc` | 关闭说明 → 清除选择 → 搜索框失焦 |

焦点在搜索框 / 下拉框 / 文本域时，字母数字不被全局快捷键劫持；按钮聚焦时
`Enter`/`Space` 走原生点击，避免重复动作。所有控件同时提供鼠标与 Tab 路径，
并带 `aria-live` 播报与可见焦点环。

## 需求对照

- **纯键盘工作台**：上述全部主流程均有键盘路径；`web/js/keyboard.js` 的
  `actionFromEvent` 是纯映射，`test/js/keymap.test.js` 覆盖全部按键与焦点边界。
- **Go 接口桩提供失败响应、不真实提交**：`internal/stub` 实现确定性故障策略
  （默认 `mixed`：约 1/4 样本持续失败、一批样本首次瞬时失败、其余成功）；
  失败提交返回 HTTP 502 且响应体携带逐项 `outcome`；成功记录仅存内存
  （`GET /api/v1/annotations/accepted` 可对账），无任何外部写入。
- **筛选/排序后当前样本与草稿不错位**：当前光标只存稳定 ID（`cursorId`），
  筛选/排序/查询只派生可见 ID 顺序，不修改光标；`test/js/model.test.js` 与
  `e2e/smoke.mjs` 均验证排序倒序、筛选隐藏当前样本后 `current-id` 与草稿不变。
- **草稿跟随样本而非行号**：`working[id]` 以样本稳定 ID 为键；队列行节点也以
  ID 缓存复用（`web/js/dom.js` 的 `QueueView`），排序改变行位置不影响草稿。
- **批量只处理选择范围，跳过/失败分开显示**：`model.scopeIds()` = 当前可见顺序
  与选择 ID 集合的交集；`planBatch` 把范围拆成待提交 / 无标签跳过 / 已成功复用；
  结果面板三栏 `成功 / 失败 / 跳过` 分别渲染（`data-testid="success-list"` 等）。
- **撤销恢复原标签和队列位置**：每次标签修改入栈 `{id, from, to, cursorId}`；
  `undo()` 恢复 `working[id]=from` 并把 `cursorId` 置为该样本 ID（即使之后已
  导航到别处或改了筛选排序），测试覆盖跨样本撤销。
- **单项更新缩小重算范围**：`applyLabel` 返回 `changedIds:[id]` 补丁；UI 只调用
  `QueueView.patchRow(id)` 重算单行视图模型并更新对应 DOM，计数/卡片做定向刷新；
  模型内置 `recompute` 计量，测试断言单项路径 `rowIds===[id]` 且
  `fullViews===0`，只有显式派生队列才全量重算。
- **并发修改分别保留成功/失败，失败续跑复用结果**：`web/js/runner.js` 的
  `BatchRunner` 用有界 worker 池并发提交，每项以 `opId` 落账、独立状态机，
  运行中再次触发返回 `RUNNER_BUSY`；续跑 `buildRetryPlan` 只取失败 ID、
  `openRetryWave` 保留成功/跳过条目，新波次生成新 `opId`；Go 侧 `Store`
  互斥保护 + 同 `opId` 幂等复用，`ProcessBatch` 用 worker 池并发且结果按请求
  顺序对齐，`go test -race` 与 `test/js/runner.test.js` 双重覆盖。

## HTTP 接口（契约前缀 `/api/v1`，版本 `keyannot.api.v1`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/health` | 健康检查与契约版本 |
| `GET` | `/labels` | 六个标签目录（含数字快捷键与颜色） |
| `GET` | `/samples` | 24 条确定性中文反馈样本（稳定 ID `kb-0001`…`kb-0024`） |
| `GET` | `/stub/config` | 读取当前桩策略/延迟/并发 |
| `POST` | `/stub/config` | 切换策略 `{mode, failIds?, latencyMs?, concurrency?}` |
| `POST` | `/stub/reset` | 清空幂等与 accepted 内存状态 |
| `POST` | `/annotations/submit` | 单条提交；成功 200、桩失败 502，体含 `outcome`；同 `opId` 重放 `reused:true` |
| `POST` | `/annotations/batch` | 批量 `{runId, items[]}`；服务端并发处理，返回同序逐项结果与汇总 |
| `GET` | `/annotations/accepted` | 桩内存中已“接受”的假提交记录（联调对账） |
| `GET` | `/`、`/js/*`、`/styles.css` | 嵌入的前端工作台；未知非 API 路径回退 `index.html` |

提交体：`{opId, runId?, sampleId, labelId, revision, attempt?}`。
失败码：`STUB_FAIL_ALL`、`STUB_CUSTOM_FAILURE`、`STUB_TRANSIENT_FAILURE`
（首次瞬时，重试可恢复）、`STUB_PERSISTENT_FAILURE`（默认混合策略下的持续故障）、
`INVALID_LABEL`、`INVALID_REQUEST`。

## 目录结构

```
cmd/keyannot/main.go        # 入口：标志位、装配、HTTP 启动
internal/dataset/           # 标签目录与 24 条稳定样本
internal/stub/               # 故障策略、幂等内存存储、并发批处理（+ 测试）
internal/server/            # 路由、JSON 信封、日志、静态/嵌入资源（+ 测试）
web/embed.go                # go:embed 打包前端
web/index.html              # 工作台结构与全部 data-testid 锚点
web/styles.css              # 键盘优先的高可见焦点样式与三栏结果布局
web/js/model.js             # 纯状态引擎：稳定 ID/草稿/视图/选择/撤销/作用域计量
web/js/runner.js            # 批量并发运行器、运行账本、续跑计划
web/js/keyboard.js          # 纯快捷键映射与绑定
web/js/dom.js               # DOM 助手与按 ID 增量行协调
web/js/render.js            # 卡片/调色板/计数/三栏结果/帮助弹窗渲染
web/js/api.js               # Go 桩客户端（502 解析为逐项失败结果）
web/js/announcer.js         # aria-live 播报与 toast
web/js/app.js               # 控制器：装配与事件编排、window.keyAnnotator 自省钩子
test/js/*.test.js           # Node 逻辑测试（21 项）
e2e/smoke.mjs               # Playwright 真实键盘端到端冒烟（60 项断言）
```

## 本地联调建议

1. 启动 `go run ./cmd/keyannot`，浏览器打开 `http://127.0.0.1:18007/`。
2. 不碰鼠标：`1`–`6` 标注 → `→` 推进；`Ctrl+A` 全选 → `Ctrl+Enter` 批量确认。
3. 默认混合策略下首批会出现成功与失败；失败栏可点条目定位，或直接按 `R`
   续跑（成功项不重复提交）。想立刻看到续跑全绿，可在右上角把桩策略切到
   “全部成功”再按 `R`。
4. 任何时候 `Ctrl+Z` 可回退最近一次标签修改并跳回该样本；`?` 查看完整快捷键。

本项目所有数据均为内置假数据，接口桩只模拟响应，不连接任何真实标注后端。
