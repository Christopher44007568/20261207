# 20261207

Repository initialized for 20261207.

## 多标签设置冲突协调

多个标签页同时修改偏好设置时的字段级冲突协调演示，本地联调由 Go 数据模拟器承担。

### 启动

```bash
cd simulator && go run .
# 打开 http://localhost:8077/ （多开几个标签页同时修改即可观察冲突协调）
```

### 行为规则

- 每个字段记录值、最后修改时间与来源（标签页 ID），界面逐字段展示。
- 无冲突字段自动合并，且保留修改来源；双方都改的互斥字段进入选择界面。
- 时间较晚但来源不明确（`sourceKnown=false`）的修改不会静默胜出，升级为人工裁决。
- 关闭冲突选择页不丢失另一方设置：双方值持久化在 `localStorage` 待决区，可点击“待决冲突”徽标重新打开。
- 裁决结果通过 `BroadcastChannel` 仅广播一次，其他标签页收到后直接应用。
- 冲突进行中收到后台新版本（SSE 推送）时，冲突完成后历史封存为只读，现有操作继续。

### 模拟器 API

- `GET /api/preferences` — 全量偏好（版本 + 字段级时间/来源 + 历史只读标记）
- `PUT /api/preferences/fields/{name}` — 写入单字段并广播新版本
- `GET /api/history` — 变更历史（封存后只读，不再追加）
- `POST /api/conflicts/complete` — 冲突协调完成，封存历史
- `GET /api/events` — SSE，推送后台新版本 / 封存事件
- `GET /api/samples/empty[?name=...]` — 空结果样例（preferences/conflicts/history/mergeResult），便于前后端对账

### 目录

- `simulator/` — Go 数据模拟器（内存存储 + REST + SSE + 空结果样例）
- `web/js/merge.js` — 字段级合并引擎（纯函数，可用 `node --check` 与 Node 断言验证）
- `web/js/sync.js` — BroadcastChannel / SSE / fetch / 待决冲突持久化
- `web/js/conflict.js` — 冲突选择界面（关闭保留双方值，裁决广播一次）
- `web/js/app.js` — 主逻辑（渲染、编辑、合并调度、封存协调）
