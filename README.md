# 20261207

Repository initialized for 20261207.

## 浏览器图像解码任务台

- 前端：`server/web/`，WebCodecs `ImageDecoder` 优先、原生
  `createImageBitmap` 兜底，支持尺寸选择、取消、单项失败重试、
  双任务结果对比、批次隔离与 Object URL/解码对象回收。
- 接口桩：`server/`（Go 标准库），本地生成 PNG，拨号层阻断外网，
  清单含固定失败来源，失败显式展示而非空列表。
- 启动：`cd server && go run ./cmd/stub -addr 127.0.0.1:8080`
- 测试：`npm test` 与 `(cd server && go test ./...)`
- 设计细节见 `docs/architecture.md`。
