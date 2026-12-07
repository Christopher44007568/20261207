# 插槽事件冒泡调试器（Slot Event Bubble Debugger）

一个零第三方 Go 依赖、前后端一体的本地调试工具：在真实的 **Shadow DOM + `<slot>`** 组件上捕获 `click` 事件，
按 `event.composedPath()` 还原事件从**目标（被分配的插槽节点）→ 插槽分配节点 `<slot>` → Shadow 内部节点 →
Shadow Root → 宿主 `<slot-debug-host>` → 外层 Light DOM 祖先 → document → window** 的完整路径；
支持调整监听器顺序并以沙箱重放对比，全过程不篡改原始事件、不夺走键盘焦点；
Go 数据服务仅监听本机回环地址，负责旧数据导入、**版本比较/迁移**与重跑前的**新任务号 + 版本核对闸门**。

## 需求对照

| 任务要求 | 实现位置 |
| --- | --- |
| 展示事件经过插槽分配节点、Shadow Root、宿主的完整路径 | `web/js/recorder.js` 的 `buildPathSnapshot`（实测 `composedPath`）；`web/js/app.js` 的 `renderPath` 渲染 14 个路径节点，3 个关键里程碑（slot / shadow-root / host）高亮 |
| 用户可调整监听器顺序并重放 | `web/js/app.js` 顺序编辑器（上下按钮 + 拖拽）；`web/js/path-model.js` 的 `buildReplayPlan` 生成确定性重放计划与时间线 |
| 调整顺序只影响重放 | 顺序草稿 `state.order` 与原始 `state.originalOrder` 分离；实时轨迹始终是浏览器原始注册顺序；e2e 断言重放后实时轨迹不变 |
| 检查不篡改原始事件 | 探针与业务包装器只读；重放基于事件快照与普通克隆对象，不向真实 DOM 派发事件；Playwright 间谍计数 `stopPropagation/stopImmediatePropagation/preventDefault` 均为 0 |
| 不夺走键盘焦点 | 全仓前端代码无 `.focus()` 调用；「派发合成点击」用 `dispatchEvent`（不移动焦点）；e2e 验证焦点始终停留在焦点探针输入框 |
| 重放结束恢复原监听器顺序 | `runReplay` 的 `finally` 无条件把顺序列表重置为 `originalOrder` 并恢复徽标；句柄与真实按钮两条路径均有 e2e 断言 |
| Go 数据服务把数据访问限制在本地 | `main.go` 默认 `127.0.0.1:8080`；`internal/server/server.go` 对所有 `/api/*` 校验 `RemoteAddr` 为 loopback，否则 403；响应带 `X-Local-Only: 1` |
| 支持版本比较 | `internal/version`（点分版本比较 + 报告）、`internal/ingest`（v1→v2 迁移）、`GET /api/version/compare`、`POST /api/records/compare`、UI「版本比较」面板 |
| 导入/重放旧数据，重跑前生成新任务号并核对版本 | `POST /api/imports` 先比较/迁移；`POST /api/tasks/prepare-rerun` **先核对版本、通过后才分配** `SBD-YYYYMMDD-####` 新任务号并建立来源关联；前端闸门按钮串联该流程，重放结果回传任务 |
| 本地测试 | `go test ./...`（版本/迁移/存储/HTTP 全链路）、`node --test`（重放引擎 10 项）、`scripts/smoke.sh`（HTTP 冒烟）、`scripts/e2e.sh`（Playwright 48 项浏览器检查） |

## 目录结构

```text
main.go                     服务入口（flag: -addr / -data / -web；默认 127.0.0.1:8080）
go.mod                      模块 slot-bubble-debugger，仅用 Go 标准库
internal/version/           版本比较与核对报告（含测试）
internal/ingest/            旧数据归一化、v1→v2 迁移（含测试）
internal/store/             本地 JSON 文件存储、任务号日序列（含测试）
internal/server/            HTTP 路由、loopback 守卫、API、内嵌 v1 示例夹具（含测试）
web/
  index.html                单页布局（舞台 / 路径 / 顺序 / 轨迹 / 版本任务）
  styles.css                开发者工具风格样式（含 Shadow 内组件样式）
  favicon.svg
  embed.go                  go:embed 打包前端，单二进制即可运行
  js/path-model.js          纯逻辑：版本、迁移、顺序、重放计划（Node 可测）
  js/recorder.js            只读探针 + composedPath 快照 + 监听器包装记录
  js/stage.js               <slot-debug-host> 真实 Shadow DOM 舞台与 7 个规范监听器
  js/api.js                 同源 /api 客户端
  js/app.js                 渲染、顺序编辑、重放编排、导入/闸门/历史、__slotDebug 句柄
tests/path-model.test.js   Node 内置测试运行器：核心引擎 10 个用例
tests/e2e-smoke.mjs        Playwright 真实浏览器 48 项端到端检查
scripts/run-server.sh       构建并在自动选择的空闲回环端口启动
scripts/smoke.sh            构建 + API 全链路冒烟 + Node 测试
scripts/e2e.sh             构建 + 启动 + Playwright e2e
internal/server/testdata/old-session-v1.json  旧版 v1 导出样例（也经 /api/fixtures/old-v1 提供）
```

## 运行

```bash
# 方式一：构建并运行（前端已 go:embed 进二进制）
go build -o slot-debugger .
./slot-debugger                 # 默认 http://127.0.0.1:8080

# 方式二：直接运行
go run .

# 方式三：npm 脚本（自动选择空闲端口，避免端口冲突）
npm start                       # = bash scripts/run-server.sh
```

打开终端输出的地址（默认 <http://127.0.0.1:8080>）。端口可用 `PORT=8131 ./slot-debugger`、
`SLOT_DEBUG_ADDR=127.0.0.1:8131` 或 `-addr 127.0.0.1:8131` 覆盖；数据目录默认 `./data`（可用 `-data` 或
`SLOT_DEBUG_DATA` 覆盖，存储 `store.json`，原子写入）。开发前端时可用 `./slot-debugger -web web` 直接读盘上的
`web/` 目录，免重新构建。

## 测试

```bash
go test ./...                   # Go 单元 + HTTP 全链路（含 loopback 403、闸门、版本拒绝）
npm test                        # Node 纯逻辑测试（重放顺序、阻断语义、v1 迁移）
bash scripts/smoke.sh          # 构建 + 空闲端口启动 + curl 验证导入/闸门/回传 + Node 测试
bash scripts/e2e.sh             # 构建 + 启动 + Playwright 48 项浏览器检查（含焦点/篡改间谍）
```

`tests/e2e-smoke.mjs` 也可在已启动服务后单独运行：`BASE_URL=http://127.0.0.1:8131 node tests/e2e-smoke.mjs`。
脚本优先使用项目内 `playwright`，并回退到本机共享的 `/home/hj/pwtest/node_modules/playwright` 与
`~/.cache/ms-playwright/chromium-1255`（可用 `CHROME_EXE` 覆盖）。

## HTTP 接口（仅 loopback）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 服务健康、`localOnly:true`、当前 Schema 版本 |
| GET | `/api/version` | 当前/旧版/支持的 Schema 版本 |
| GET | `/api/version/compare?a=1&b=2` | 点分版本比较报告（relation/compatible/migratable） |
| POST | `/api/version/compare` | 同上，body `{"a":1,"b":2}` |
| GET | `/api/fixtures/old-v1` | 内置 v1 旧数据样例 |
| POST | `/api/imports` | 导入原始调试包；服务端核对版本、v1→v2 迁移并落库，返回 `import` + `versionCheck` + `bundle`；新版本返回 422 `version_mismatch` |
| GET | `/api/imports` / `/api/imports/{id}` | 导入记录列表 / 详情（含迁移后 bundle） |
| POST | `/api/tasks` | 保存实时捕获，分配新任务号 `SBD-YYYYMMDD-####` |
| GET | `/api/tasks` / `/api/tasks/{taskNo}` | 任务列表 / 详情（含 runs） |
| POST | `/api/tasks/prepare-rerun` | **重跑闸门**：入参 `{importId}` / `{sourceTaskNo}` / `{bundle}`；先 `Normalize` 核对版本（失败 422 且不分配号），通过后生成新任务号、建立来源关联，返回 `{taskNo, versionCheck, bundle, gate:"new_task_number_and_version_verified"}` |
| POST | `/api/tasks/{taskNo}/runs` | 回传重放结果（顺序、步骤、执行/跳过数、摘要），任务置 `completed` |
| POST | `/api/records/compare` | 比较两条记录（importId/taskNo/inline bundle）的版本与路径/监听器/轨迹数量差 |
| GET | `/api/state` | 首屏聚合：服务信息、版本、最近任务与导入 |
| GET | `/`、`/js/*`、`/styles.css` | `go:embed` 的前端静态资源（JS 带正确 MIME） |

任务号格式为 `SBD-YYYYMMDD-####`，按本地日期维护日序列并持久化在 `data/store.json`（原子替换写入）；
导入号 `IMP-####`、重放记录号 `RUN-####` 同为本地自增。

## 数据版本与旧数据闸门

- 当前 Schema 为 **v2**：会话包含 `format:"slot-bubble-debug"`、`schemaVersion:2`、`event`（纯快照）、
  `path[]`（`id/kind/label/tree/landmark/...`）、`listeners[]`（`id/name/nodeId/phase/orderIndex`）、
  `originalOrder[]`、`trace[]`。
- 旧版 **v1** 导出使用 `version:1`、`taskId`、`nodes[]`（`type/selector`）、`listeners[]`（`node/order`）、
  `trace[]`（`listener`）。`internal/ingest` 与前端 `path-model.migrateV1ToV2` 提供同构迁移：
  排序原始注册顺序、`nodes→path`、`type→kind` 并按 kind 推导 `tree/landmark`、`taskId→sourceTaskNo`。
- 前端「载入 v1 示例旧数据」或「导入旧数据 JSON」会把**原始包** POST 给 Go 服务（而非先在浏览器迁移），
  由服务端给出权威的 v1→v2 比较；点击「核对版本并生成新任务号后重跑」时，`prepare-rerun` 再次核对并
  分配全新任务号，前端收到成功响应后才启动重放动画，结束后把重放顺序与结果回传该任务。
- 版本高于服务支持（如 v99）时导入与闸门均返回 422，UI 闸门置 `blocked`，且不会消耗任务序列。

## 交互与安全模型

- **真实捕获**：点击舞台中被插槽分配的绿色按钮（可信点击），或点击「派发合成点击（焦点安全）」
  （`target.dispatchEvent(new MouseEvent("click",{bubbles,composed,cancelable}))`，不调用 `.click()`/`.focus()`）。
  窗口捕获探针在捕获阶段读取一次 `composedPath()` 与事件纯数据快照；7 个业务监听器经记录器包装，
  按真实注册顺序把调用写入实时轨迹。
- **顺序调整**：右侧列表是「重放顺序草稿」。上移/下移按钮与拖拽只改草稿；浏览器真实监听器的注册顺序与
  实时轨迹完全不受影响。重放引擎按草稿顺序产出步骤，每步高亮对应路径节点与列表行；默认全部执行，
  勾选「重放沙箱模拟宿主 stopPropagation」可观察基于规范路径位置的阻断/跳过语义（仅作用于克隆事件）。
- **恢复**：无论重放完成、停止还是异常，`finally` 都把列表重置为 `originalOrder`，徽标回到「原始注册顺序」。
- **焦点**：应用代码不调用任何 `focus()`；页面提供「焦点探针输入框」与实时 `activeElement` 读数便于人工/自动化核验。
- **事件完整**：记录器不调用任何变更方法；e2e 通过 `addInitScript` 包装 `Event.prototype` 的三个方法计数，
  全流程断言调用次数为 0。

## 自动化钩子

页面加载后暴露 `window.__slotDebug`：

```js
__slotDebug.getState()          // 服务在线状态、路径里程碑、原始/当前顺序、轨迹顺序、闸门、焦点等快照
__slotDebug.capture()           // 焦点安全地派发一次插槽 click 并返回状态
__slotDebug.setReplayDelay(ms)  // 调小重放步进延时（测试用）
__slotDebug.setOrder([...ids])  // 写入重放顺序草稿（必须是完整排列）
__slotDebug.moveListener(id, -1|1)
__slotDebug.replay(order?)       // 运行重放，resolve 为 { steps, executed, skipped, orderUsed }
__slotDebug.importFixture()      // 载入并导入内置 v1 样例
__slotDebug.importBundleObject(bundle)
__slotDebug.gateRerun()          // 走版本核对 + 新任务号闸门并执行重放
```

`tests/e2e-smoke.mjs` 即基于该句柄与真实 DOM 点击/断言编写，共 48 项检查。
