# 20261207

Repository initialized for 20261207.

## 内容哈希校验工作台

基于 Web Crypto + Web Worker 的本地内容哈希校验工具。

- `web/` 前端工作台：`index.html`、`app.js`、`hash-worker.js`
- `server/` Go 接口桩：`/api/hash-records` 返回字段结构稳定的响应，
  支持 `?scenario=ok|empty|fail` 区分正常、空态与故障

### 运行

```sh
cd server && go run .
# 打开 http://localhost:8787/
```

### 行为要点

- 大对象在 Worker 内分段计算，页面保持可交互；分段结果按 index 顺序拼接，
  并核对分段字节总数与源长度一致
- 取消即终止 Worker、丢弃分段缓冲，不保留部分摘要
- 切换算法清空旧摘要并重算；来源对象修改后自动重算
- 真实空内容产出合法空摘要，与计算失败的错误态严格区分
- 删除来源对象前，当前选择先进入暂存区
- 批量校验中缺依赖的记录只等待补齐或标记失败，不伪造默认结果
