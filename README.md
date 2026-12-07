# 焦点轮廓主题编辑器（Focus Outline Theme Editor）

一个可比较**浅色 / 深色 / 高对比度**三种环境下焦点轮廓的可见性、对比度与遮挡的主题编辑器。
调整轮廓后直接在**真实 `<button>`、原生 `<a>` 链接和复合控件**（标签页、分段控件、开关、自定义下拉）
上检查；颜色修改只预览当前目标分区；主题导入走“先完整校验、后原子替换”，失败自动恢复旧值。
配套的 **Go 标准库 mock server** 为“焦点轮环节”提供带延迟的逐操作响应、结构化异常原因、
带来源版本/错误点的操作台账，以及从错误点重试/跳过的恢复流程。

前端是零第三方依赖的原生 ES Module（`web/`），后端只用 Go 标准库（`cmd/` + `internal/`），
前端资源通过 `go:embed` 打进单个二进制。测试分三层：Go 单元/HTTP 测试、Node `node:test` 纯逻辑测试、
Playwright 真实 Chromium 端到端冒烟（自动构建并启动 Go 服务）。

## 快速运行

```bash
# 方式一：Go 直接运行（默认 127.0.0.1:18009）
go run ./cmd/focus-editor -addr 127.0.0.1:18009

# 方式二：npm 脚本（等价）
npm run server
```

打开：

- 编辑器（三环境对比 + 真实控件舞台 + 焦点轮控制台）：<http://127.0.0.1:18009/>
- 普通页面（只应用**已发布**主题，不加载编辑器脚本）：<http://127.0.0.1:18009/normal>
- 健康检查：<http://127.0.0.1:18009/api/health>

常用参数：`-addr host:port`。mock 焦点轮的默认延迟/故障策略可在页面右侧“Go mock 异常策略/响应延迟”
切换，也可以通过 `GET/POST /api/focus-rounds/config` 修改。

## 测试与自检

```bash
go test ./...            # Go：主题校验/对比度几何、焦点轮故障与恢复、HTTP 契约（含原子回滚）
go test -race ./...      # 带竞态检测再跑一遍
npm test                 # Node 20+：22 个 node:test 用例（颜色数学、主题校验、规划、差异坐标、状态机、静态契约）
npm run check:js         # 全部浏览器 JS / e2e 语法检查
npm run test:all         # check:js + npm test + go vet + go test
npm run e2e              # Playwright 真实 Chromium：28 项端到端断言
```

`npm run e2e` 会：`go build` 出 `.runtime/focus-editor-e2e` → 选空闲端口启动服务 →
用本机缓存的 Chromium（优先 `PLAYWRIGHT_CHROMIUM`，其次 `~/.cache/ms-playwright/chromium-1255` 等）
和 `/home/hj/pwtest` 下的 Playwright 模块（可用 `PLAYWRIGHT_MODULE` 覆盖）跑完整流程 →
写出 `.runtime/e2e-smoke.json`（逐项 PASS/FAIL）与 `.runtime/e2e-final.png`，全部通过时退出码为 0。
当前环境实测：`go test -race ./...` 全绿、`npm test` 22/22、`npm run e2e` 28/28。

## 架构与数据流

```
web/catalog.json                 12 个真实焦点目标 + 3 个分区的唯一目录（Go 与浏览器共用）
web/js/color.js                  WCAG 对比度/亮度、可见性评级、环形几何与遮挡计算（纯函数）
web/js/theme-model.js            主题文档、校验、CSS 变量、过滤/排序、故障判定、差异构造（纯函数）
web/js/round-engine.js          焦点轮下一步动作/状态判定（纯函数）
web/js/controls.js              真实 button/a 与可键盘操作的复合控件 DOM 工厂
web/js/stage.js / compare.js    舞台三分区与三环境对比卡片（按分区/卡片作用域写入轮廓变量）
web/js/metrics-dom.js           读取真实 computed outline、用 rect/elementsFromPoint 测遮挡
web/js/round-panel.js           焦点轮编排：真实聚焦→实测→POST 操作→异常/恢复
web/js/round-view.js            状态、台账、带来源/待办坐标的差异卡、恢复时间线渲染
web/js/import-dialog.js         文件/粘贴导入、本地完整校验、错误坐标展示
web/js/app.js                   状态、令牌编辑、分区作用域预览、发布、原子导入回滚、系统规则监听
web/normal.js + normal.html     独立普通页面，只 GET /api/theme 应用已发布主题
internal/theme/                 主题类型、颜色解析、Validate（字段+坐标）、对比度/遮挡/差异数学
internal/focusround/            目录过滤、Round/Op/Diff/Recovery、延迟、故障注入、恢复状态机
internal/server/                路由、原子 ThemeStore、HTTP 契约、嵌入静态资源与 /normal
cmd/focus-editor/main.go        标志位、HTTP 服务、优雅退出
e2e/                            Playwright 冒烟（harness + core/round/surface 场景）
test/js/                        node:test 纯逻辑与静态契约测试
testdata/                       导入样例：import-good.json(v7) / import-bad.json(字段错误)
```

关键约定：来源版本写作 `v<theme.version>`（草稿叠加 `·草稿` 标记）；待办坐标统一为
`<section>/<targetId>/<property>`，例如 `buttons/btn-primary/outline-color`；
错误点坐标为 `<catalogCoordinate>/focus-cycle`，例如 `buttons/btn-secondary/outline/focus-cycle`。

## HTTP 契约（Go mock server）

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 服务、schema、目录版本、运行时长 |
| `GET /api/targets` | 12 个真实目标与 3 个分区目录（来自 `web/catalog.json`） |
| `GET /api/theme` | 当前**已发布**主题（普通页面与回滚锚点） |
| `POST /api/theme/import` | 原子导入：校验失败返回 `422` + `fieldErrors`（含 coordinate），旧主题不变；成功返回新主题 |
| `POST /api/theme/publish` | 发布编辑器草稿（同样先校验后替换） |
| `GET/POST /api/focus-rounds/config` | mock 延迟（0–5000ms）与故障策略 `off/fail-once/always` |
| `POST /api/focus-rounds` | 用 `{selection, filters, sourceVersion, mode, outline, delayMs, fault}` 创建一轮，返回含 `planned` 的 Round |
| `GET /api/focus-rounds` / `GET /api/focus-rounds/{id}` | 轮次列表 / 完整快照（ops、diffs、recovery、errorPoint） |
| `POST /api/focus-rounds/{id}/ops` | 提交一个序列操作：服务按 `delayMs` 延迟；命中故障点返回 `502` 与结构化 `error{code,reason,coordinate,errorPoint}`，成功则落台账并生成差异 |
| `POST /api/focus-rounds/{id}/recover` | `{strategy:"retry"|"skip"}` 记录恢复动作；retry 后客户端重发错误序列（fail-once 不再故障），skip 解析该序列 |
| `GET /api/audit/ledger` | 跨轮次的全部操作台账（每行含 sourceVersion 与 errorPoint） |

手工演练恢复链路：

```bash
# 1) 建一轮：按钮分区、第 2 步注入仅一次的遮挡异常、延迟 0
RID=$(curl -s -X POST localhost:18009/api/focus-rounds -H 'Content-Type: application/json' -d '{
  "selection":{"objectId":"btn-primary"},
  "filters":{"kinds":["button","link","composite"],"focusableOnly":true},
  "sourceVersion":"v1","mode":"light",
  "outline":{"color":"#0969da","width":3,"style":"solid","offset":2},
  "delayMs":0,"fault":{"mode":"fail-once","atSeq":2,"code":"FOCUS_RING_OCCLUDED","reason":"焦点环被遮挡条覆盖"}}' | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])')
# 2) 提交 seq=1（成功）与 seq=2（502，带原因与错误点）
curl -s -X POST localhost:18009/api/focus-rounds/$RID/ops -H 'Content-Type: application/json' \
  -d '{"seq":1,"sourceVersion":"v1","observation":{"focused":true,"outlineColor":"rgb(9,105,218)","outlineWidth":3,"outlineStyle":"solid","outlineOffset":2,"ratioSurface":5.19,"occlusionPct":0}}'
curl -s -i -X POST localhost:18009/api/focus-rounds/$RID/ops -H 'Content-Type: application/json' \
  -d '{"seq":2,"sourceVersion":"v1","observation":{"focused":true}}'
# 3) 恢复后重发 seq=2，再依次提交剩余序列，最后 GET 轮次看到 status=recovered 与 diffs
curl -s -X POST localhost:18009/api/focus-rounds/$RID/recover -H 'Content-Type: application/json' -d '{"strategy":"retry"}'
```

## 需求对照

| 题面要求 | 实现位置与可观察行为 |
| --- | --- |
| 比较浅色/深色/高对比度下的可见性、遮挡、对比度 | `web/js/compare.js` 渲染三张环境卡，各含真实按钮/链接/分段控件；`color.js`/`internal/theme/metrics.go` 计算 WCAG 对比度、3:1/4.5:1/7:1 等级、可见性分数与几何遮挡比例；卡片显示 `metric-contrast-*`、`metric-visibility-*`、`metric-occlusion-*` |
| 调整轮廓后预览真实按钮、链接、自定义控件 | `web/js/controls.js` 用真实 `<button>`/`<a>` 与 role=tablist/radiogroup/switch/combobox 复合控件构建 `web/catalog.json` 的 12 个目标；令牌经 CSS 变量驱动真实 `outline` |
| 焦点轮廓在真实按钮、链接、复合控件上检查 | e2e 点击/聚焦 `target-btn-primary`、`target-link-docs`、`cmp-tabs` 后读取 `getComputedStyle` 的 outline 宽/样式/颜色/偏移（28 项断言中的前 9 项）；焦点轮逐目标真实聚焦并回传实测 |
| 修改颜色后仅预览目标分区 | 轮廓变量只写到所选 `[data-preview-section]` 容器（`stage.applySpecToSection`）；e2e 用 MutationObserver 证明属性变更全部落在按钮分区，链接/复合分区变量与来源标记保持 `v1` |
| 导入失败不能留下半应用主题 / 失败恢复旧值 | 前端 `validateTheme` 全量校验后才回调；`app.handleImport` 在服务端确认前不改状态，失败用快照重同步；Go `ThemeStore.Commit` 先 `Validate` 再换指针，`422` 返回全部字段坐标。e2e 用 `testdata/import-bad.json` 验证错误坐标与 v1 不变，用 `import-good.json` 验证 v7 原子生效；Go 测试覆盖坏导入后旧颜色/版本不变 |
| Go mock server 为焦点轮提供延迟响应，异常给出原因 | `internal/focusround/ops.go` 每次操作 `time.Sleep(delay)`；故障返回 `FOCUS_RING_OCCLUDED`/`ROUND_UPSTREAM_TIMEOUT` 等 code、中文 reason 与 `ErrorPoint` 坐标，HTTP 502；`internal/server/round_handlers.go` 映射状态码 |
| 高对比度模式优先系统规则 | `web/styles.css` 的 `@media (forced-colors: active)` 用 `Canvas/CanvasText/Highlight/ButtonText/LinkText` 与 `!important` 覆盖 HC 作者色；`app.js` 监听 `forced-colors`/`prefers-contrast` 显示系统优先横幅；e2e 用 `emulateMedia({forcedColors:'active'})` 验证横幅与系统环色（不等于作者黄 `#ffe500`） |
| 打印不应用编辑态轮廓 | `@media print` 强制所有 `[data-focus-target]` 的 `outline:none !important` 并隐藏控制台/面板/遮挡探针；e2e 模拟 print 后断言 `outline-style:none` 且运行按钮不可见 |
| 普通页面不应用编辑态轮廓 | `/normal` 是独立文档（`web/normal.html` + `normal.js` + `normal.css`），只 `GET /api/theme` 应用已发布主题，不引用 `app.js`/轮控制台；e2e 在新页面用键盘 Tab 验证已发布青色 `rgb(13,148,136)` 焦点环 |
| 围绕焦点轮的恢复过程 | 失败轮显示“从错误点恢复/跳过该步”；`Manager.Recover` 写 `RecoveryRecord`，retry 走 fail-once 已消耗的故障点，skip 写 skipped 台账行；界面有恢复时间线；e2e 验证 failed→recovered、1 条恢复记录、12 行台账（含失败行与重试行） |
| 列出差异时带来源和待办坐标 | `DiffItem.Source{type,version,mode,token,roundId}` 与 `Todo{section,targetId,selector,property,coordinate}` 由 Go `buildDiffs` 与 JS `buildDiffItems` 同构生成；`round-view.js` 渲染“来源/待办坐标”，每条可“定位到真实控件”（聚焦+高亮）与标记已处理；e2e 断言 `v1`、`outlines.light.color`、`buttons/btn-primary/outline-color`、`ring-occlusion` |
| 所选对象或过滤条件更新后，每轮操作记下来源版本和错误点 | 每轮创建时快照 `RoundContext{selection,filters}`，每个 `Op` 都带 `sourceVersion`、`context`、`errorPoint`（成功为 null、失败含序号/坐标/码/原因/尝试次数）；右侧台账表与 `GET /api/audit/ledger` 可对账；Go 测试断言每行 sourceVersion 非空、成功行 errorPoint 为 null、失败行 errorPoint 完整，且选择/过滤快照不被后续更新改写 |

## 目录与验证产物

- Go 测试：`internal/theme/theme_test.go`、`internal/focusround/round_test.go`、`internal/server/server_test.go`（含 `-race`）。
- Node 测试：`test/js/color.test.js`、`theme-model.test.js`、`round-engine.test.js`、`contract.test.js`。
- E2E：`e2e/harness.mjs`（构建/起服/浏览器/记录器）、`scenarios-core.mjs`（渲染/真实焦点/分区作用域）、
  `scenarios-round.mjs`（轮次异常-恢复-差异坐标-原子导入）、`scenarios-surface.mjs`（普通页面/打印/forced-colors）、`smoke.mjs`。
- 运行 `npm run e2e` 后查看 `.runtime/e2e-smoke.json`（28 项明细）与 `.runtime/e2e-final.png`。

设计取舍：焦点轮的“真实聚焦与环测量”在浏览器完成（保证检查的是真实控件），Go mock 负责延迟、故障、
台账与差异来源的权威记录；前端纯引擎与 Go 规则同构，各自有测试。mock 数据只存进程内存，重启即清空，
不产生任何外部写入。
