# 展项控制页 · 横竖屏适配

展项控制台的横竖屏自适应实现：旋转期间防误触、当前步骤与未提交说明保留、
布局重排、旋转锁定/不支持时的按钮替代、后台新版本一次处理与审计，以及按版本
区分的 Go 本地响应服务和旧请求保护。

## 运行

```bash
go run ./cmd/mockserver -addr 127.0.0.1:8080 -web web
# 浏览器打开 http://127.0.0.1:8080/
```

## 测试

```bash
go test ./...          # Go 响应服务测试（固定样例、版本区分、出错步骤）
npm test               # Node 内置测试运行器：24 个前端逻辑用例
```

## 目录

- `cmd/mockserver` — Go 本地响应服务，托管静态页并回传固定样例。
- `internal/mockapi` — 固定样例与 HTTP 处理器；稳定版 `1.4.0`、测试版 `2.0.0`，
  每个响应带 `X-Data-Source`/`X-Version` 头，错误带 `atStep` 出错步骤。
- `web/js/orientation.js` — 方向检测、旋转锁定期、误触拦截、手动按钮替代、
  稳定后重新测量可操作区域。
- `web/js/session.js` — 当前步骤与说明草稿，`localStorage` 持久化；旋转阻断时
  拒绝步骤切换，未提交草稿保留到显式确认。
- `web/js/requestguard.js` — 请求序号/通道令牌、过期判定、确认结果不可覆盖、
  归档记录，以及按 `(通道, 环节, 版本)` 去重的审计日志。
- `web/js/api.js` — 统一错误归一化（`atStep` + `dataSource`）。
- `web/js/phase.js` — 横竖屏环节编排：样例加载、后台新版本一次处理、旧请求演示。
- `web/js/app.js` — DOM 装配与事件绑定。
- `test/js` — 前端单元/集成测试（Node `node:test`，无第三方依赖）。

## 需求对照

| 需求 | 实现位置 |
| --- | --- |
| 横竖屏重排预览/步骤/操作区 | `web/styles.css` 的 `data-orientation` 网格区 |
| 旋转期间不能误点击 | 全屏遮罩 + 捕获阶段 `click` 吞掉 + 控件 `pointer-events` 锁 |
| 误触不改变当前步骤 | `SessionStore.goToStep/next/prev` 的 `blockReason` |
| 未提交说明保留 | `SessionStore.saveNote` 草稿 + `localStorage` |
| 恢复方向后重新测量 | `OrientationManager` 稳定回调执行 `measure` |
| 锁定/不支持时按钮替代 | `requestOrientation` 原生锁失败回退手动 override |
| 后台新版本记录出处与出错步骤 | `AuditLog.recordVersionOnce`、`ApiClient` 错误归一化 |
| Go 固定样例按版本区分 | `internal/mockapi` 的 `samples` 表与测试 |
| 筛选变化后旧结果归档 | `RequestGuard.setFilter` 生成 generation 并归档 |
| 确认结果不被旧请求替换 | `RequestGuard.canApply` 对已确认结果拒绝写入 |

## 页面操作

- 顶部“竖屏/横屏/跟随设备”按钮在旋转锁定或设备不支持时作为替代输入。
- “模拟后台新版本推送”演示一次处理；重复推送只记录一次。
- “模拟出错环节”下拉可在拉取、布局、确认环节注入失败，审计区显示出错步骤。
- “模拟旧请求晚到”演示过期响应被丢弃，当前确认结果保持不变。
