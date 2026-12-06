# 自定义元素注册与加载面板

## 运行

```bash
go build -o registry-server . && ./registry-server
# 打开 http://localhost:8080
```

## 功能

- **分类诊断**：重复标签（`duplicate`）、不合法命名（`invalid_name`）、版本冲突（`version_conflict`）
  分别诊断；页面本地预检与 Go 接口失败响应并排比对。
- **卸载与重注册**：卸载前确认无实例引用；已挂载（实例 > 0）元素不能强制替换，
  重新注册生成新版本。
- **注册环节任务**：异步推进 parse → validate → diff → apply → publish；
  取消时保留差异来源与未处理位置（检查点），可从检查点恢复。
- **迟到结果去重**：同一业务记录（`recordId`）在注册环节只产生一份定义，
  迟到结果标记 `late_duplicate` 并丢弃。
- **错误清理**：`POST /api/cleanup` 移除错误/已卸载定义，其余组件继续运行。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/state` | 注册表、任务、事件日志 |
| POST | `/api/validate` | 只诊断不注册 |
| POST | `/api/register` | 校验失败返回 409/422 失败响应；通过则 202 进入异步注册环节 |
| POST | `/api/tasks/{id}/cancel` | 取消任务并落检查点 |
| POST | `/api/tasks/{id}/resume` | 从检查点恢复 |
| POST | `/api/elements/{name}/unload` | 卸载无实例版本 |
| POST | `/api/elements/{name}/instances` | 模拟实例挂载/卸载（`delta`） |
| POST | `/api/cleanup` | 清理错误定义 |
