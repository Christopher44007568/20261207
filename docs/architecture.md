# 浏览器图像解码任务台

纯本地实现的浏览器端图像解码任务台，外加一个阻断外网的 Go 接口桩。

## 目录结构

```
server/
  cmd/stub/main.go      # 接口桩入口
  server.go             # 路由、清单与图片处理器、静态资源内嵌
  manifest.go           # 两个批次的确定性清单（含固定失败来源）
  blocking.go           # 仅允许回环地址的 HTTP 客户端（拨号层阻断外网）
  images.go             # 标准库 image/png 本地生成测试图
  web/
    index.html
    styles.css
    js/
      api-client.js       # 清单请求，失败抛出可读错误
      task-model.js       # 阶段枚举、尺寸预设、任务记录
      resources.js        # ResourceBag / ResourceRegistry 资源回收
      decode-engine.js    # WebCodecs 优先、原生 ImageBitmap 兜底
      decode-controller.js# 批次纪元、并发槽、取消、重试、单项事件
      compare.js          # 结果对比纯函数
      app.js              # DOM 装配与行级重渲染
tests/                  # Node 内置测试运行器的单元/装配测试
```

## 运行

```bash
cd server
go run ./cmd/stub -addr 127.0.0.1:8080
```

浏览器打开 `http://127.0.0.1:8080/`。所有图片由桩服务本地生成，
`BlockingClient` 在 TCP 拨号阶段拒绝任何非回环主机，外网访问不会被
静默吞掉或伪装成空列表。

## 测试

```bash
npm test                 # 18 个 Node 测试（逻辑 + DOM 装配冒烟）
(cd server && go test)   # Go 路由与外网阻断测试
```

## 关键设计

- 批次隔离：`DecodeController` 维护单调递增 `epoch`，切换批次时
  中止全部在途解码并 `releaseAll()`；旧批次的异步回调用 epoch 与
  AbortController 身份双重校验，过期结果直接丢弃，绝不混入新批次。
- 取消：每个任务一个 `AbortController`，信号贯穿 `fetch` 与解码引擎；
  取消后阶段为 `canceled`，资源袋立即回收 Object URL 与解码对象。
- 失败重试：仅 `failed` / `canceled` 可重试，`retry(id)` 只重置目标
  任务，其他任务的 `attempts` 与状态不变。
- 资源回收：`ResourceBag` 统一登记 Object URL 与所有带 `close()` 的
  对象（`ImageDecoder`、`VideoFrame`、`ImageBitmap`），取消、重试、
  改尺寸、批次切换、页面卸载都会释放，且释放幂等。
- 缩小重算范围：控制器每个状态变化只派发携带单个 `taskId` 的 `task`
  事件，UI 只更新对应行的变化字段；只有批次事件才重建整表。
- 阶段区分：`idle`（尚未开始）与 `fetching` / `webcodecs` / `native`
  （真实解码中）使用不同徽标与文案。
- 失败可见：清单请求失败渲染错误面板与重试按钮，固定的
  `*-broken.png` 来源返回 500，任务行显示失败徽标和错误信息，
  不会把失败误显示为空列表。
