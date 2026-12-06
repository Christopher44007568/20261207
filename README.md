# 20261207

Repository initialized for 20261207.

## 展项讲解组件 + 容器查环节本地服务

### 运行

```sh
cd server && go build -o exhibit-server .
PORT=8091 ./exhibit-server   # 默认 :8080
# 打开 http://localhost:8091
```

### 结构

- `server/main.go` — Go 本地服务。`/api/container-check/*` 的所有响应都带
  `X-Container-Check-Version` 响应头与 `version` 字段，为容器查环节标明响应版本。
- `web/index.html` / `web/styles.css` / `web/app.js` — 展项讲解组件。

### 行为要点

- 组件放在 `container-type: inline-size` 的侧栏里，按容器宽度切换：
  ≥560px 横向图文、320–559px 纵向卡片、<320px 折叠摘要；布局切换纯 CSS，
  用户换布局后仍停留在同一讲解步骤。
- 图片槽位用 `aspect-ratio` 预留、标题与按钮区预留最小高度，字体或图片
  迟到都不会遮挡按钮；素材失败时在预留位显示说明占位。
- `@media print` 隐藏滑杆、按钮等交互控件，正文按 DOM 顺序完整输出。
- 容器查环节取消任务后保留「已完成 / 待处理」两份清单分别处理；
  「重试未执行」只触发仍处 pending 的步骤。
- 后台每 1.5s 刷新状态，刷新前后保存并恢复勾选草稿（含 sessionStorage
  兜底）与焦点位置。
