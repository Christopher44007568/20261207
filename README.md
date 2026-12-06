# 20261207

Repository initialized for 20261207.

## 资源加载优先级面板

本地联调服务（Go）+ 前端面板，展示脚本/图像/字体的请求阶段，支持暂停、继续、重试、取消与优先级调整。

```sh
go build -o resprio .
./resprio            # 默认 :8090，可用 -addr 修改
```

打开 http://localhost:8090 ，点击「填充示例任务」即可联调。

- `GET /api/load?kind=script|image|font&name=...&latency=ms&fail=1`：延迟响应；`fail=1` 返回 503 及 JSON 原因。
- 调度器并发上限 2，优先级只重排未开始任务；取消即移除行，不留占位；重试生成新任务身份；迟到的低优先级结果不会覆盖区域内的高优先级状态。
