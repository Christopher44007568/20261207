# 横向时间轴视口管理（Go 数据服务 + 原生前端）

一个可横向滚动的项目时间轴，聚焦“视口状态”的一致性：缩放、拖动、筛选、
详情往返、事件更新与重置视口都不会丢失当前时间窗口或选中定位。

## 目录结构

```
timeline/
├── cmd/server/main.go          # HTTP 入口与路由
├── internal/timeline/          # 事件模型、内存存储、视口查询、种子数据
├── internal/session/           # “横向时环节”生命周期与本轮资源管理
├── web/
│   ├── index.html
│   ├── css/style.css
│   ├── js/api.js               # 接口封装
│   ├── js/viewport.js          # 窗口/缩放/拖动/键盘/重置核心逻辑
│   ├── js/render.js            # 刻度、网格、事件条渲染
│   ├── js/detail.js            # 详情面板与环节交互
│   ├── js/main.js              # 控制器
│   └── tests/viewport.test.mjs # 前端核心逻辑测试
└── go.mod
```

## 运行

```bash
cd timeline
go run ./cmd/server                     # 默认 :8080
PORT=56789 go run ./cmd/server          # 指定端口
TIMELINE_WEB=$(pwd)/web go run ./cmd/server
```

打开 `http://localhost:<port>/`。

## 测试

```bash
go test ./...                  # 后端：视口裁剪/筛选/稳定 ID/环节生命周期
node --test web/tests/viewport.test.mjs   # 前端：锚点缩放/保窗/键盘/重定位/重置/往返
```

## 视口接口约定字段

`GET /api/viewport?windowStart=<ms>&windowEnd=<ms>&kinds=&statuses=&owner=`

响应字段（横向时间轴视口管理的契约）：

| 字段 | 含义 |
| --- | --- |
| `windowStart` / `windowEnd` | 当前时间窗口（Unix ms，半开区间），筛选/缩放后原样回显 |
| `defaultStart` / `defaultEnd` | 初始视口范围，供“重置视口”恢复 |
| `visibleEvents[]` | 与窗口相交且通过筛选的事件，含 `clipped` 与 `clippedSide` |
| `orderedIds[]` | 稳定 ID 的有序列表，键盘导航与更新重定位以此为准 |
| `totalMatched` | 通过筛选的事件总数（含窗口外事件） |
| `revision` | 数据版本号，每次写回递增 |

`visibleEvents[]` 中每个事件输出：`id`（稳定业务 ID）、`title`、`owner`、
`kind`、`status`、`startAt`、`endAt`、`updatedAt`、`clipped`、
`clippedSide`（`left` / `right` / `both` / 空）。

其余接口：`GET /api/facets`、`GET /api/events/{id}`、`PUT /api/events/{id}`、
`POST /api/sessions`、`POST /api/sessions/{id}/writeback`、
`POST /api/sessions/{id}/confirm`、`DELETE /api/sessions/{id}`。

## 行为与需求对应

- 缩放：以光标处时间为锚点，锚点时间在缩放前后屏幕位置不变。
- 拖动：窗口整体平移，跨度保持不变，松手后按新窗口重新查询。
- 筛选：只替换事件集合，`windowStart/windowEnd` 保持不变。
- 详情往返：进入前快照窗口与选中项，返回恢复到同一时间点。
- 键盘移动：仅在未被裁剪的事件间循环，永不落在裁剪区域。
- 事件更新：按稳定 ID 重新定位；ID 消失则清空选中，`revision` 递增。
- 重置视口：恢复初始时间范围并清空选中事件。
- 并行环节：每个入口独立 `sessionId`，互不影响。
- 资源释放：环节关闭即撤掉只服务本轮的资源（cancel 通道、草稿、视口状态）。
- 写回确认：后台写回后状态为 `writeback_pending`，用户确认前绝不标记成功；
  确认后才是 `confirmed`。
