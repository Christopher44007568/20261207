# 多元素动画相位协调器

协调多个元素的 **入场（enter）/ 等待（wait）/ 退出（exit）** 三阶段动画，
用户操作可以在任意阶段中断，中断后元素的视觉状态与业务状态回到同一个检查点。

## 需求与实现对照

| 需求 | 实现位置 |
| --- | --- |
| 多元素入场、等待、退出的相位协调 | `src/phase-coordinator.js` |
| 用户操作可中断任意阶段 | `PhaseCoordinator.interrupt()`，基于 `AbortController` |
| 中断后视觉状态与业务状态回到同一检查点 | `_rollbackToCheckpoint()`，检查点处二者天然一致 |
| 减少动效时直接进入最终可操作状态 | `reducedMotion`：跳过等待计时、零延迟应用入场/退出 |
| 重新播放只恢复目标元素 | `PhaseCoordinator.replay(targetIds)`，其余元素不被触碰 |
| 取消动画释放计时器和样式占用 | `PhaseCoordinator.cancel()` + `DomTarget.release()` |
| 切换对象/更改条件后，回退前列出旧版之后的变化 | `ComplexPhaseCoordinator.switchContext()` 返回 `rolledBackChanges` |
| 迟到结果隔离 | 版本号不匹配进入 `lateResults`，不写入当前状态 |
| 矛盾结果保留两份来源 | 同 key 不同载荷进入 `conflicts`，两个来源都保留 |
| Go 端只提供阶段/检查点样例，不保存动画草稿 | `samples/` 只读；`/api/drafts/*` 一律返回 `501` |

## 目录结构

```
samples/                 Go 只读样例：阶段、检查点、中断路径
server/                  无状态 HTTP 服务（含路由测试）
cmd/phase-server/        服务入口，同时托管 web 演示与 /src 模块
src/
  phase-coordinator.js   核心相位协调器（中断、检查点、重放、取消）
  complex-phase-coordinator.js
                         上下文版本、变更清单、迟到/矛盾结果处理
  dom-target.js          DOM 适配器，管理内联样式与计时器占用
  scheduler.js           DefaultScheduler（真实计时）/ VirtualScheduler（测试时钟）
  events.js              轻量事件发射器
test/                    Node 内置测试框架，零第三方依赖
web/                     浏览器演示页面
```

## 核心概念

- **检查点（checkpoint）**：每个阶段边界捕获一次。检查点上每个元素的
  `visualState` 与 `businessState` 相等，因此中断回退不会产生状态漂移。
- **中断（interrupt）**：abort 当前阶段的等待，回滚到最近检查点，释放该阶段
  占用的计时器，业务状态冻结在检查点。
- **取消（cancel）**：在中断回滚基础上，额外调用每个目标的 `release()`，
  清除全部内联样式与挂起计时器。
- **重放（replay）**：只对指定目标先恢复到最近检查点，再跑一遍相位；
  不写入新检查点，也不触碰其他目标。
- **减少动效（reduced motion）**：入场/退出零延迟应用，等待阶段整体跳过，
  用户直接落在最终可操作状态，且不持有任何计时器。

## 复杂协调器

`ComplexPhaseCoordinator` 在核心协调器之上处理对象切换与异步结果：

- 每次 `switchContext()` 产生新版本号，并把上一上下文之后累积的变更
  （中断、取消、已应用结果等）作为 `rolledBackChanges` 返回。
- `submitResult()` 校验结果携带的版本号：过期版本进入 `lateResults` 隔离区。
- 同版本同 key 但载荷不同的两个来源进入 `conflicts`，两份来源都保留，
  先到结果继续可用，矛盾结果可通过 `getConflict(key)` 查询。

## Go 端职责边界

Go 服务 **完全无状态**，只暴露复现中断路径所需的样例：

- `GET /api/samples`：全部样例（3 条中断路径 + 减少动效 + 取消清理）。
- `GET /api/samples/{id}`：单条样例。
- `POST/PUT/PATCH/DELETE /api/drafts...`：一律 `501 Not Implemented`，
  服务端不保存任何用户动画草稿。

## 运行

```bash
# Go 测试
go test ./...

# JS 测试（Node >= 20，无需安装依赖）
node --test test/*.test.js

# 启动服务并打开演示页 http://localhost:8080/
go run ./cmd/phase-server -addr :8080 -web web -root .
```

演示页提供：开始、任意阶段中断、取消释放、单元素重放、减少动效开关，
以及复杂协调器的上下文切换、迟到结果与矛盾结果注入。
