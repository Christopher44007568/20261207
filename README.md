# 异步任务结果缓存工作台

按输入参数缓存异步任务的前端工作台，覆盖命中、过期、取消、失败重算、共享子任务隔离、
来源删除联动失效、版本防护、旧版本恢复批量处理、Go 代理联调与并发编辑合并保护。

## 目录结构

- `src/core/`：零依赖核心逻辑，可同时在浏览器与 Node 中运行。
  - `canonical.js`：稳定序列化、FNV-1a 哈希、语义化版本比较。
  - `result-cache.js`：缓存存储，键 = 输入 + 版本 + 共享子任务键，带来源/子任务双索引。
  - `task-runner.js`：任务执行器，区分命中与重算，支持 TTL、取消、失败重算、在途合并、幂等。
  - `workbench.js`：门面，负责旧版本恢复与批量处理，两类结果独立分桶。
  - `merge-guard.js`：并发编辑合并保护，dirty 字段不被后台合并挤掉。
- `proxy/`：Go 请求代理，按调用先后记录、回放同一结果、幂等去重、可编排失败。
- `web/`：浏览器工作台（`index.html` / `app.js` / `styles.css` / `vendor/`）。
- `test/`：Node 内置测试框架的单元测试、装配测试与端到端冒烟脚本。

## 快速开始

```bash
npm test          # 28 个单元/装配测试
npm run smoke     # 构建 Go 代理并跑端到端冒烟（记录顺序/回放/幂等/失败重算）
npm run serve     # 启动 Go 代理并托管工作台，浏览器打开 http://localhost:8080
```

`web/vendor/` 是核心模块的浏览器副本，修改 `src/core/` 后执行 `npm run vendor` 同步。

## 需求与实现对照

### 1. 缓存键：输入 + 版本 + 共享子任务

`ResultCache.buildKey` 对三段做稳定序列化后哈希（`result-cache.js`）：

- 输入对象键顺序不影响键（`stableStringify` 递归排序）。
- 任务名包裹在输入中，不同任务即使输入相同也不会撞键。
- 子任务键由 `TaskRunner.resolveSubKeys` 同步递归解析；子任务版本或子输入变化，
  父任务键随之变化，杜绝不同任务共享子结果时的错误复用。

### 2. 命中、过期、取消、失败重算

- **命中**：`getFresh` 只认 `confirmed` 且未到 `expiresAt` 的条目；返回
  `outcome: 'cache-hit'`、`fromCache: true`，与真实重算 `'recomputed'` / `fromCache: false` 严格区分。
- **过期**：TTL 到期后命中失败，自动重新计算；`pruneExpired` 可手动清理。
- **取消**：执行前落 `pending` 占位，`cancel` 触发 `AbortController` 并只删除 pending；
  已确认结果保留（`cancelPending` 对 confirmed 返回 false）。
- **失败重算**：异常写入 `status: 'error'`；`retry` 对 error/过期条目重算，
  对已确认条目直接返回缓存，不产生第二次副作用。
- **在途合并**：同键并发调用共享同一个 Promise，只执行一次。

### 3. 版本防护：过期重算不能覆盖新版本

键内含版本号，版本升级后新键与旧键天然隔离。`confirm` 另有防御性版本检查，
 旧版本结果回写时若条目版本更高则拒绝（返回 null，outcome 为 error 并提示拦截）。
`bumpVersion` 升级后旧缓存保留但不再被命中。

### 4. 来源删除联动失效

缓存条目带 `sources`，`sourceIndex` 维护来源 -> 缓存键，`subIndex` 维护子任务键 -> 父键。
`invalidateSources` 沿两张索引做图遍历级联：删除某来源后，直接依赖项、复用它们作为
共享子任务的父任务、以及更上层祖先全部同步失效。

### 5. 旧版本恢复与批量处理

`Workbench.restoreAndBatch` 先 `restore` 快照（保留 `restoredFromVersion` 标记），
按当前任务版本与子任务键重新映射键，再批量执行并分桶：

- `restoredHits`：回放旧版本缓存，`outcome: 'replayed-restored'`。
- `recomputed`：缺失/过期/被来源失效后的真实重算。
- `errors` / `canceled` 独立成桶。

### 6. 重试不产生重复副作用

- 核心层：成功条目重试直接命中缓存；幂等键 + `idempotencySeen` 记录已成功执行。
- Go 代理：同一 `idempotencyKey` 的第二次请求被 `duplicate-blocked`，
  直接回放首次响应并带 `X-Idempotent-Replay: 1`，不执行真实逻辑；失败不写入幂等表，允许重算。

### 7. Go 请求代理本地联调

- `POST /proxy/execute`：执行或回放，支持 `replay` 与 `idempotencyKey`。
- `GET /proxy/records`：按调用先后返回记录（`seq` 递增，模式含
  `execute / replay / duplicate-blocked / failure`）。
- `POST /proxy/fail-next`：编排接下来 N 次失败，用于失败重算联调。
- `POST /proxy/reset`：清空记录与幂等表。
- 回放模式返回与首次完全相同的响应体。

### 8. 并发编辑合并保护

`MergeGuard` 维护 `doc`（当前文档）、`base`（最近同步基线）与 `dirty`（编辑中字段）：

- 后台合并只覆盖非 dirty 字段；dirty 字段与后台值冲突时保留本地值并登记冲突，
  不会被静默挤掉。
- `localCommit` 提交后清除 dirty；`resolveWithRemote` 可显式采用后台值解决冲突。

## 测试

- `npm test`：28 个测试，覆盖键构造、TTL、取消、版本防护、级联失效、恢复分桶、
  在途合并、幂等重试与合并保护。
- `cd proxy && go test ./...`：代理记录顺序、回放一致性、幂等去重、失败恢复。
- `npm run smoke`：真实拉起 Go 代理的 HTTP 端到端验证。
