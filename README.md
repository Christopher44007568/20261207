# 屏幕阅读器表格摘要（Screen-Reader Table Summary）

面向大数据虚拟滚动表格的可访问浏览摘要系统：为当前行、列、排序和选择范围
提供简洁播报。包含一个浏览器前端模块和一个 Go 编写的边界受控响应服务。

## 目录结构

```
server/                         Go 响应服务（屏幕阅读器表格摘要）
  cmd/tablesummary/main.go      入口、配置与优雅退出
  internal/table/               数据模型、排序、边界钳制与摘要组装
  internal/api/                 HTTP 路由、请求身份中间件、诚实错误
web/                            前端虚拟表格与播报模块
  js/announcer.js               去重、批量合并、离开即停、句柄/监听清理
  js/store.js                   状态与 API 客户端（请求身份、AbortController）
  js/windowing.js               纯虚拟滚动窗口计算（稳定行列身份）
  js/table-controller.js        编排：键盘导航、排序、选择、摘要刷新
  js/main.js / index.html       浏览器演示入口
  tests/                        node:test 单元与集成测试
```

## 需求与实现对照

- 虚拟滚动回收 DOM 不重复朗读：`announcer.js` 的去重键基于稳定的
  行/列身份、排序、选择与数据修订版本，而不是 DOM 节点；同一身份只朗读一次。
- 批量移动只播报最终位置：`schedule()` 合并刷新窗口内的多次更新，
  控制器对快速行移动做去抖，仅最后一次位置触发服务摘要与播报。
- 排序或选择变化更新摘要：排序/选择接口提升 `revision`，前端强制刷新摘要；
  批量选择只回传一次最终摘要，不产生逐行碎读。
- 离开表格停止后续播报：`leaveTable()` 停用播报器、清空队列与定时器；
  `reenter()` 可在回到表格时恢复且不重复上一单元格。
- 失败不伪装成完整结果：服务端返回独立错误结构（不含 `announcement`），
  前端 `announceFailure()` 明确播报“更新失败”，绝不回放过期成功摘要。
- 收尾处理临时句柄和监听：`destroy()` 断开 MutationObserver、移除窗口与
  表格事件监听、中止全部 `AbortController`、移除 live region 并加锁状态。
- 边界受控数据：服务端对窗口大小硬上限（`MaxWindowSize=100`）、
  选择与排序规则数量上限、请求体 1 MiB 上限；非法参数钳制而非崩溃。
- 保留原请求身份：入站 `X-Request-Id` 原样回显，缺失则生成；错误响应同样携带。

## 运行

```bash
# 启动服务并托管前端（默认 :8080，1000 行演示数据）
cd server
go run ./cmd/tablesummary

# 或构建后指定静态目录
go build -o tablesummary ./cmd/tablesummary
STATIC_ROOT=../web PORT=8080 ./tablesummary
```

打开 `http://localhost:8080/`，用方向键、Home/End、PageUp/PageDown 导航，
空格切换选择，工具栏切换排序。

## 接口

- `GET  /api/table/window?start=&limit=` 边界受控的行窗口
- `POST /api/table/summary` 当前行列/视口的简洁摘要与播报文案
- `POST /api/table/sort` 更新排序并返回新窗口
- `POST /api/table/selection` 批量选择，返回最终摘要
- `GET  /health` 健康检查

所有响应回显 `X-Request-Id`；失败响应形如
`{"error": "...", "status": 409, "requestId": "..."}`。

## 测试

```bash
cd server && go test -race -count=1 ./...   # 竞态检测 + 单元/HTTP 测试
cd web && npm test                          # node:test 播报/状态/控制器测试
```
