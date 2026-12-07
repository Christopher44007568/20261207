# 布局稳定性回归器（Layout Stability Regressor）

一个本地联调的页面布局稳定性回归工具：在真实浏览器舞台中采集
**字体替换、图像插入、异步区块出现** 三类变更前后的元素位置，
把结论严格区分为 **真实位移 / 隐藏元素 / 阈值内 / 用户标记可接受 / 新增 / 移除 / 稳定**，
支持标出可接受位移、重跑同一场景得到稳定比较、把异常元素定位到具体冲突，
并由 Go 请求处理器**并发下发各场景结果、支持切换场景**。

## 需求与实现对照

| 需求（题面要点） | 实现位置 |
| --- | --- |
| 对比字体替换、图像插入、异步区块出现前后的元素位置 | `src/fixtures.js`（三场景夹具与变更动作）、`src/snapshot.js`（`getBoundingClientRect` 采集）、`src/app.js`（运行管线） |
| 用户可标出可接受位移，并重跑同一场景 | `src/app.js` 的阈值输入、逐元素「标记可接受 ≤Tpx / 撤销」、`#rerun-btn`；策略随重跑请求下发；`src/layout-diff.js` 的 `acceptances` 规则 |
| 不能把隐藏元素的变化计入结果 | `src/snapshot.js` 的 `detectHidden`（`[hidden]`/`display:none` 链/零盒）；双端分类器把任一侧不参与布局的元素判为 `hidden`，不进入 `moved` 与判定；结果中单独分组展示 |
| Go 请求处理器承担本地联调，分别下发并发结果，允许切换场景 | `internal/server/server.go`、`internal/server/dispatch.go`（每场景一个 goroutine，NDJSON 逐条 `scenario-result`）、`internal/server/handlers_api.go`；前端 `src/api-client.js`、`web/index.html` 场景列表 |
| 区分真实位移、隐藏元素、可接受阈值 | `internal/layoutdiff/layoutdiff.go` 与 `src/layout-diff.js` 同规则；共享契约向量 `testdata/diff-cases.json` 被 Go/Node 测试同时消费 |
| 重跑同一场景得到稳定比较 | 字体/素材全部仓库内锁定并记录 sha256（`internal/scenarios/scenarios.go`、`web/assets/`）；采集前 `preloadPinnedFonts` + `waitForLayoutSettle`；`compareAttempts` 输出重跑最大偏差，E2E 实测 `0.00px` |
| 修复前后快照使用同一字体和素材版本 | 每次快照携带 `assetManifest`（版本+sha256）；`AssetVersionsMatch` 校验，不一致给出 `asset-conflict` 判定与告警；顶栏版本芯片常驻 |
| 清理场景不删除历史证据 | `internal/evidence/store.go` 只追加证据包与索引；`POST /api/scenarios/{id}/clean` 仅记录清理动作并返回保留条数；E2E 断言清理后证据数量不减 |
| 异常元素可定位到具体冲突 | 每个 `moved/added/removed` 结论带 `conflict{code,source,triggerId,relatedIds}`（`FONT_METRICS`/`IMAGE_INSERTION`/`ASYNC_BLOCK_APPEAR`）；「定位」在舞台高亮+滚动并弹出冲突卡片，点击舞台元素也可反查 |
| 重复同类动作失败后不展示无法辨认的混合结果 | `src/run-controller.js` 代次令牌（generation/token）隔离旧轮迟到事件；运行级失败清空本轮 items；整区原子重渲染；新运行 `abort` 旧流与旧管线；E2E 5 连并发 + 故障注入验证 |
| 关闭并重新进入界面时销毁每轮专属状态 | `app.destroy()`：abort 请求/舞台任务、`AbortSignal` 移除全部监听、清计时器、`RunController.destroy()`、清空舞台与动态结果；关闭回到启动屏，重开为全新实例（阈值/标记/结果归零，服务端证据保留） |

## 快速运行

```bash
# 1) Go 单元/接口/并发测试（零第三方依赖，Go >= 1.22，本机为 1.27）
go test ./...

# 2) JS 核心测试（Node >= 20，零依赖）
node --test test/*.test.js      # 或 npm test

# 3) 启动本地联调服务（默认 127.0.0.1:8057）
npm run server
# 等价于：
go run ./cmd/layout-regressor -addr 127.0.0.1:8057 -web web -data .data/evidence
# 打开 http://127.0.0.1:8057/

# 4) 浏览器端到端回归（可选；脚本优先使用 playwright，
#    本机若无 node_modules 会回退到 /home/hj/pwtest 的 playwright 与已装 Chromium）
node scripts/e2e-check.mjs      # 或 npm run e2e（需先启动服务）
```

`scripts/gen-assets.mjs` 可确定性重新生成 `web/assets/img/hero-insert-v1.png`
（零依赖 PNG 编码器），字体为随仓库分发的 DejaVu Sans/Serif 2.37（含许可证）。

## 架构与数据流

```
浏览器 web/index.html + /src/app.js
  ├─ src/fixtures.js      共享被测页面夹具 + 三种变更动作
  ├─ src/snapshot.js       真实 DOM 测量：rect / rendered / hiddenReason / 素材等待 / 定位高亮
  ├─ src/layout-diff.js   纯判定引擎（阈值、接受规则、隐藏隔离、重跑稳定性）
  ├─ src/run-controller.js 运行代次状态机：令牌隔离、失败清空、destroy
  ├─ src/ndjson.js         增量 NDJSON 解析
  └─ src/api-client.js     场景/证据/异步片段/并发流客户端
        │  ① 逐场景渲染基线 → 采 before
        │  ② 应用变更（字体类 / 插入锁定 PNG / 拉 Go 异步片段注入）→ 采 after
        │  ③ POST /api/regression/dispatch {runId, items:[{scenarioId,before,after,policy}]}
        ▼
Go 请求处理器 internal/server
  ├─ internal/scenarios   三场景目录 + 锁定资产版本（启动时计算 sha256）+ 异步片段
  ├─ internal/layoutdiff   与 JS 同规则的 Go 判定（消费同一份 testdata 向量）
  ├─ internal/evidence     只追加证据库（runs/<runId>.json + evidence-index.jsonl + cleanup.jsonl）
  └─ Dispatcher            每个场景一个 goroutine 并发 Compare，事件经 channel 按完成顺序 flush
        │  NDJSON：run-start → scenario-result / scenario-error（每场景一条，分别下发）
        │              → run-complete；同时落盘历史证据
        ▼
前端按 runId/代次渲染：汇总芯片、场景标签、finding 行、冲突卡片、稳定性徽标、历史证据
```

策略调整（改阈值、标记/撤销可接受）时，前端直接用 `layout-diff.js` 对已采集快照即时重判；
点击「重跑同一场景」会用当前策略重新测量并再次走 Go 并发下发，服务端证据保留每一轮原始结果。

## HTTP API（本地联调）

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查 |
| `GET /api/scenarios` | 三个场景元数据 + `manifest`（字体/图片版本与 sha256） |
| `GET /api/scenarios/{id}` | 单场景 |
| `GET /api/scenarios/{id}/block?delay=220` | 异步区块场景的 Go 下发片段（默认延迟 220ms，可模拟异步到达） |
| `POST /api/regression/dispatch` | NDJSON 并发流：逐场景 `scenario-result`/`scenario-error`，最后 `run-complete`；`injectFault:true` 返回 500 用于失败隔离演练；item 级 `injectError:true` 下发单场景错误 |
| `POST /api/regression/run` | 同样并发计算的普通 JSON 接口，返回按请求顺序排列的 `events` |
| `GET /api/evidence?scenarioId=` | 历史证据索引（最新在前） |
| `GET /api/evidence/{runId}` | 完整证据包（前后快照、策略、结果） |
| `POST /api/scenarios/{id}/clean` | 清理场景实时状态并记录清理动作；**不删除**证据，返回 `preservedEvidence` |
| `GET /`、`GET /src/*`、`GET /assets/*` | 托管演示页、ESM 核心模块与锁定素材 |

## 判定规则（Go 与 JS 完全一致）

- 元素以稳定 `data-lr-id` 匹配；位置只比较 `x/y` 位移（`dx/dy/distance`），尺寸变化不计位移。
- 任一侧快照中元素不参与布局（`[hidden]`、祖先/自身 `display:none`、零盒）→ `hidden`，
  不计入 `moved` 与通过判定，仅在「已忽略的隐藏元素」分组展示。
- 两侧均可见：`distance ≈ 0` → `stable`；命中用户接受规则且度量 ≤ 容差（支持 `both/x/y` 轴向）
  → `accepted`；否则 `≤ thresholdPx` → `within-threshold`；其余 → `moved` 并附冲突归因。
- 仅后快照存在且可见 → `added`；仅前快照存在且可见 → `removed`；单侧隐藏 → `hidden`。
- 前后快照资产清单的版本/sha256/path 不一致 → `verdict=asset-conflict` 并给告警。
- 判定 `verdict`：有 `moved/removed` → `fail`；资产版本冲突 → `asset-conflict`；否则 `pass`。

字体场景内置 372px 固定宽度度量样本：DejaVu Sans Bold 20px 下换 2 行、
DejaVu Serif Bold 20px 下换 1 行，切换后下游元素稳定产生约 **-25px** 位移，
保证在不同桌面视口下都能复现可观测的字体度量回归。

## 竞态、失败与生命周期

- 每次运行生成新 `runId` 与单调代次令牌；流事件与异步管线在每个阶段边界校验代次，
  旧代次迟到结果一律进入 `stale` 隔离，不写入状态。
- 运行级失败（含故障注入 500、网络错误、结果不完整）清空本轮 items，
  结果区只渲染清晰失败横幅与重试入口；多场景中单个失败只产生该场景错误卡，其余场景独立展示。
- 新运行会 `abort` 上一轮 Fetch/流；快速连点或 5 代并发时只有最后一代渲染，
  E2E 断言结果行 `data-finding-id` 全局唯一、无错误横幅。
- 「关闭界面」调用 `app.destroy()`：abort 全部请求与舞台任务、
  通过 `AbortSignal` 移除根节点全部监听、清理定时器、销毁 `RunController` 订阅与状态、
  清空舞台；「打开」创建全新 App，阈值/接受标记/当前结果全部回到默认，
  历史证据仍由 Go 存储提供。

## 目录结构

```
cmd/layout-regressor/main.go     Go 服务入口（-addr/-web/-src/-data）
internal/scenarios/              场景目录、锁定资产清单、异步片段
internal/layoutdiff/             纯判定引擎 + 共享向量测试
internal/evidence/               只追加历史证据存储
internal/server/                 HTTP 路由、NDJSON 并发分发、处理器与测试
testdata/diff-cases.json         Go/JS 共享判定向量（6 个用例）
src/                             浏览器端 ESM 核心（判定/代次/快照/夹具/API/应用）
test/                            Node 内置测试（19 项，零依赖）
web/                             演示页面、样式、锁定字体与图片素材
scripts/gen-assets.mjs           确定性生成 PNG 素材
scripts/e2e-check.mjs            Playwright 44 项端到端校验（截图在 artifacts/e2e/）
```

## 验证记录

- `go test ./...`：`layoutdiff`（共享向量）、`evidence`、`server`（路由/NDJSON 并发/故障/证据/清理/静态资源/并发屏障）全部通过。
- `node --test test/*.test.js`：19 项通过（6 个共享向量双端一致 + 代次隔离 + NDJSON 分包等）。
- `node scripts/e2e-check.mjs`：47 项浏览器检查全部通过，覆盖三场景真实位移、隐藏隔离、
  标记接受与重跑 `0.00px` 稳定、冲突定位、三场景并发下发、故障失败隔离、
  5 代重复运行无混合、关闭重进状态销毁、清理保留证据；截图与 `checks.json` 见 `artifacts/e2e/`。

本项目不依赖任何第三方 Go/Node 包即可完成单元测试与服务运行；
E2E 脚本仅在本机已有 Playwright 环境下运行，不属于交付必需步骤。
