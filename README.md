# 嵌套插槽布局编排

页面布局组件（命名插槽 / 嵌套插槽 / 动态顺序）+ Go 本地编排服务。

## 运行

```sh
go build -o slotlayout . && ./slotlayout -addr 127.0.0.1:8080 -flaky
# 打开 http://127.0.0.1:8080
```

- `-data`：布局持久化文件（默认 `data/layout.json`）
- `-flaky`：模拟每次运行首个步骤的瞬时失败，便于在「编排运行记录」中核对重试依据

## 测试

```sh
go test ./...
```

## 需求映射

- 命名 / 嵌套插槽、动态顺序：`web/app.js` 树形编辑器，拖拽或上移/下移按钮排序与嵌套
- 拖拽后保持可访问名称与焦点：`aria-label` 由插槽 `name` 派生，重排后 `restoreFocusAndSelection()` 重新聚焦被拖动项
- 缺失插槽回退内容：无内容插槽渲染 `（回退内容）…` 占位
- 重复名称阻止保存：前端 `duplicateNames()` 拦截 + 服务端 `ValidateLayout` 返回 422
- 配置保存在本地：`localStorage` 实时写入 + 服务端 JSON 文件持久化
- 失败重试与可核对依据：`server/orchestrator.go` 指数退避重试，每次尝试记录到 `GET /api/runs/{id}`
- 删除插槽进入待分配区：`deleteSlot()` 将内容移入 `unassigned`，可放回顶层
- 撤销恢复顺序和原选择：撤销栈快照包含 `slots`、`unassigned`、`selectedId`
- 并发修改恢复：乐观版本号，冲突返回 409，前端加载最新并保留旧编辑可撤销
- 旧任务结束后换新标识：每次 `Start()` 生成新 run ID 并递增 generation
