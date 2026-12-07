# 本地音轨媒体会话命令仲裁

一组可切换本地音轨的播放系统：页面按钮、耳机/锁屏媒体键和小窗操作全部
经过同一个命令仲裁器，由 Go 本地服务持久化裁决并标明响应版本与响应时间。

## 架构

- `cmd/mediaserver`：Go 本地服务，提供静态页面、音轨清单和仲裁 API。
- `internal/arbitration`：仲裁存储，内存 + JSONL 落盘，版本号单调递增，
  按去重键返回既有裁决，重启后状态保留。
- `web/js/arbiter.js`：纯逻辑仲裁器，维护当前音轨版本、播放去重表和
  规范裁决记录（无 DOM 依赖，可直接在 Node 下单测）。
- `web/js/arbiter-sync.js`：与 Go 服务同步，合并服务版本/响应时间，
  面板恢复可见时按版本增量对账。
- `web/js/player.js`：单一 `<audio>` 播放器，所有入口统一走仲裁器；
  暂停不改动 `currentTime`，进度同时写入 `localStorage`。
- `web/js/media-session-adapter.js`：Media Session 适配层；能力缺失时
  `supported=false`，不安装任何处理器，页面按钮与小窗照常工作。
- `web/js/mini-window.js`：Document Picture-in-Picture 小窗，不支持时
  降级为页内浮窗，两种形态共享同一播放器和版本。
- `web/js/arbitration-panel.js`：仲裁面板，渲染、本地保存与执行结果
  使用同一份规范记录，对账时显式报告不一致条目。

## 需求如何满足

- 切换音轨即递增 `trackVersion`，旧版本命令立即以
  `stale-track-version` 拒绝，旧会话的延迟播放/暂停/拖动无法影响新音轨。
- 同一音轨版本下重复 `play` 折叠到同一条裁决记录：仲裁器只执行一次、
  只向服务提交一次，服务端再按去重键兜底，保证不会启动两个音轨。
- 页面、耳机、锁屏、小窗的命令都携带同一 `trackVersion` 经过同一仲裁器。
- 浏览器没有 Media Session 时自动降级，按钮状态与小窗仍由同一播放器驱动。
- 暂停保留 `currentTime` 并持久化进度，恢复播放从原位置继续。
- 仲裁面板在页面重新可见或面板展开时调用 `reconcile()` 增量拉取，
  展示、保存和执行结果以服务版本为准保持吻合。
- Go 服务每条响应都带单调递增的 `version` 和 UTC `responseTime`，
  并额外提供 `/api/arbitrations/version` 查询最新版本。

## 运行

```bash
go run ./cmd/mediaserver -addr 127.0.0.1:8080
# 打开 http://127.0.0.1:8080
```

参数：`-web`（静态目录，默认 `web`）、`-data`（JSONL 路径，默认
`data/arbitrations.jsonl`）。

## API

- `GET /api/health`：服务名与响应时间。
- `GET /api/tracks`：扫描 `web/audio` 得到的音轨清单。
- `POST /api/arbitrations`：提交一条裁决，返回带 `version` 与
  `responseTime` 的记录；重复去重键返回 `200` 与原记录，新记录返回 `201`。
- `GET /api/arbitrations?after=N`：拉取版本号大于 N 的记录；
  N 超过最新版本时返回 `409`。
- `GET /api/arbitrations/version`：最新版本号与响应时间。

## 测试

```bash
go test ./...                                  # Go 存储与 HTTP 测试
node --test 'tests/**/*.test.mjs'              # 仲裁器与播放器单测
RUN_E2E=1 node --test tests/e2e-server.test.mjs # 对接真实 Go 服务
```
