# 横向章节阅读器 · CSS 滚动捕捉编辑器

横向章节阅读器与“CSS 滚动捕捉编辑器”。本地联调接口桩由 Go 编写，按版本生成章节边界数据；前端为零依赖原生 ES Module，支持捕捉点 / 滚动边距 / 键盘跳转范围 / 起始章节配置，以及删除、重排、撤销和完整吸附遥测。

## 快速开始

```bash
go run ./cmd/snapreader -addr :8080
# 打开 http://localhost:8080
```

也可以使用 `npm run serve`（底层同样调用 `go run`）。

## 接口桩（Go）

| 路由 | 说明 |
| --- | --- |
| `GET /api/versions` | 返回支持的边界 schema 版本（默认 `v2`） |
| `GET /api/boundaries?version=v1` | 旧版：仅章节元素边框盒（`start_x/end_x/top/bottom`） |
| `GET /api/boundaries?version=v2` | 新版：边框盒 + 含 `scroll-margin`/`scroll-padding` 的吸附目标 `targets[].x` |
| `GET /api/health` | 健康检查 |

可选查询参数：`count`、`itemWidth`、`gap`、`containerWidth`、`scrollPadding`、`scrollMargin`。未知版本返回 `400`。

版本结果按 schema 区分：`v1` 为 `snap-boundaries/v1`（蛇形命名、无 targets），`v2` 为 `snap-boundaries/v2`（驼峰命名、含吸附点与边距字段）。前端 `js/api.js` 对两种结构分别归一化，`v1` 由客户端根据元素边界自行计算吸附点。

吸附点几何与浏览器 `scroll-snap-align: start` 一致：

```
scrollLeft = offsetLeft - scroll-margin-left - 容器 scroll-padding-left（小于 0 时钳制为 0）
```

## 前端结构

所有 JS 均为纯 ES Module，DOM 访问集中在适配层，核心逻辑可直接在 Node 中测试：

| 文件 | 职责 |
| --- | --- |
| `internal/server/web/js/geometry.js` | 选项校验、按实际元素边界重算吸附点、最近/当前/下一目标、自由停靠判定、键盘步进 |
| `internal/server/web/js/engine.js` | `SnapEngine`：滚动停靠、标记、遥测、删除/重排/撤销、临时关闭与恢复 |
| `internal/server/web/js/telemetry.js` | 手势与程序化事件分流；触屏惯性对同一目标去重 |
| `internal/server/web/js/history.js` | 配置 + 章节顺序 + 滚动位置的一体化快照栈 |
| `internal/server/web/js/dom-adapter.js` | 章节渲染、CSS 写入、键盘/滚轮/触摸事件、`ResizeObserver` 接入 |
| `internal/server/web/js/api.js` | Go 接口调用与 v1/v2 归一化 |
| `internal/server/web/js/storage.js` | 设置本地持久化（关闭捕捉不丢设置） |
| `internal/server/web/js/app.js` | 界面装配与控件联动 |

## 行为约定（对应需求）

- **按实际边界重算**：内容宽高变化（`ResizeObserver`）、删除或重排后调用 `recompute()`，从元素实时 `offset*` 重建吸附点，并自增 `boundaryRevision`，使旧吸附点全部失效；当前滚动位置在可行时保持不变。
- **自由滚动不是失败**：停靠在两个吸附点之间时状态为 `free`（界面显示“自由停靠（正常，非失败）”），不产生失败事件、不写遥测；只有落在容差内才记 `on-snap`。
- **删除 / 重排 / 撤销**：每次编辑前压入包含配置、章节 ID 顺序与 `scrollLeft` 的快照。撤销恢复配置、章节顺序（含元素 `order` 与已删除节点）和滚动位置；恢复过程的程序化滚动不写入吸附遥测。
- **当前 / 下一目标标记**：滚动过程持续更新 `.snap-current` / `.snap-next` 类与顶部“当前目标 / 下一目标”指示。
- **遥测分流**：程序化跳转（API、初始定位、恢复）记 `origin=programmatic`；键盘、滚轮、触摸等用户触发记 `origin=gesture`，并区分 `input`（`keyboard/wheel/touch/drag/api/init/resume`）。
- **惯性去重**：触摸惯性滚动若再次停在同一吸附目标，`recordSnap(..., inertia:true)` 返回 `null`，同一目标只计数一次；移动到新目标仍正常记录。
- **临时关闭 / 重新启用**：关闭时写入 `scroll-snap-type: none`，保留全部设置且不入编辑历史；关闭期间的自由滚动不补齐、不记日志。重新启用时只对当前最近章节做一次 `resume` 跳转，从该章继续，不回放关闭期间经过的章节。
- **键盘跳转范围**：方向键 / PageUp / PageDown 每次跨越 `keyboardStep` 个章节，并钳制在章节范围内；起始章节通过 `startChapter` 在加载时定位。

## 测试

```bash
go test ./...                                  # Go 边界生成与 HTTP 接口测试
npm test                                       # Node 前端逻辑测试（node:test，零依赖）
./scripts/smoke.sh                             # 启动真实服务做端到端冒烟
```

前端测试通过 `web-tests/helpers/fake-dom.js` 提供最小假 DOM 与手动定时器，覆盖：

- 吸附几何、最近目标、自由停靠判定与键盘步进
- 手势 / 程序化分流与触屏惯性去重
- 尺寸变化重算、删除与重排失效、撤销恢复顺序与滚动位置
- 关闭期间不记日志、重新启用只恢复到最近章节
- 适配层的键盘事件、`ResizeObserver` 与 CSS 写入

## 目录

```
cmd/snapreader/            # 服务入口
internal/snap/             # 边界生成（v1/v2）与几何规则
internal/server/           # HTTP 路由 + go:embed 前端
internal/server/web/       # 前端静态资源（HTML/CSS/JS）
web-tests/                 # node:test 前端测试与假 DOM
scripts/smoke.sh           # 端到端冒烟脚本
```
