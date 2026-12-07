// 内容哈希校验工作台主逻辑。
// 关键约束：
// - 大对象在 Worker 中分段计算，页面保持可交互；
// - 分段结果按 index 顺序拼接，并核对分段总长度与源长度一致；
// - 取消后终止 Worker、丢弃分段缓冲，不留下部分摘要；
// - 切换算法清空旧摘要；来源对象变更后重新计算；
// - 真实空内容（合法空摘要）与计算失败（错误态）严格区分。

'use strict';

const CHUNK_SIZE = 4 * 1024 * 1024;
const STUB_BASE = 'http://localhost:8787';

const els = {
  algorithm: document.getElementById('algorithm'),
  sampleSize: document.getElementById('sample-size'),
  btnGenerate: document.getElementById('btn-generate'),
  btnDeleteSource: document.getElementById('btn-delete-source'),
  btnStart: document.getElementById('btn-start'),
  btnCancel: document.getElementById('btn-cancel'),
  sourceStatus: document.getElementById('source-status'),
  progress: document.getElementById('progress'),
  progressText: document.getElementById('progress-text'),
  digestBox: document.getElementById('digest-box'),
  digestMeta: document.getElementById('digest-meta'),
  stashList: document.getElementById('stash-list'),
  btnLoadBatch: document.getElementById('btn-load-batch'),
  btnRunBatch: document.getElementById('btn-run-batch'),
  batchBody: document.querySelector('#batch-table tbody'),
  log: document.getElementById('log'),
};

const state = {
  source: null,        // { id, version, size, buffer }
  sourceVersion: 0,
  worker: null,
  jobId: 0,
  running: false,
  chunks: null,        // 有序分段结果缓冲
  expectedChunks: 0,
  stash: [],           // 删除来源前暂存的选择
  batchRecords: [],
};

function log(message) {
  const time = new Date().toLocaleTimeString();
  els.log.textContent += `[${time}] ${message}\n`;
  els.log.scrollTop = els.log.scrollHeight;
}

// ---------- 样例生成（纯浏览器） ----------

function generateSample(size) {
  const buffer = new ArrayBuffer(size);
  const view = new Uint8Array(buffer);
  // 确定性伪随机内容，便于复算核对。
  let seed = 0x2f6e2b1;
  for (let i = 0; i < size; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    view[i] = seed & 0xff;
  }
  return buffer;
}

function setSource(buffer) {
  state.sourceVersion += 1;
  state.source = {
    id: `sample-${state.sourceVersion}`,
    version: state.sourceVersion,
    size: buffer.byteLength,
    buffer,
  };
  els.sourceStatus.textContent =
    `来源对象 ${state.source.id} · ${formatSize(state.source.size)}`;
  els.btnDeleteSource.disabled = false;
  els.btnStart.disabled = false;
}

function formatSize(n) {
  if (n === 0) return '0 B（空内容）';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// ---------- 摘要展示 ----------

function clearDigest(reason) {
  els.digestBox.textContent = '（无摘要）';
  els.digestBox.className = 'digest empty';
  els.digestMeta.textContent = reason || '';
}

function showDigest(hex, meta) {
  els.digestBox.textContent = hex;
  els.digestBox.className = 'digest';
  els.digestMeta.textContent = meta;
}

function showDigestError(message) {
  els.digestBox.textContent = `计算失败：${message}`;
  els.digestBox.className = 'digest error';
  els.digestMeta.textContent = '失败态与空内容摘要严格区分';
}

// ---------- 哈希会话（Worker 生命周期） ----------

function terminateWorker() {
  if (state.worker) {
    state.worker.terminate();
    state.worker = null;
  }
  state.running = false;
  state.chunks = null;
  state.expectedChunks = 0;
  els.btnCancel.disabled = true;
}

function startHash() {
  if (!state.source) {
    log('无来源对象，无法开始校验');
    return;
  }
  terminateWorker();
  clearDigest('计算中…');

  const jobId = ++state.jobId;
  const algorithm = els.algorithm.value;
  const { id, version, size, buffer } = state.source;
  // 拷贝一份交给 Worker，避免计算期间源缓冲区被外部改动。
  const snapshot = buffer.slice(0);

  state.worker = new Worker('hash-worker.js');
  state.running = true;
  state.chunks = [];
  state.expectedChunks = size === 0 ? 1 : Math.ceil(size / CHUNK_SIZE);
  els.btnCancel.disabled = false;
  els.progress.value = 0;
  els.progressText.textContent = '0%';
  log(`开始校验 ${id}（v${version}），算法 ${algorithm}，分段 ${state.expectedChunks} 个`);

  state.worker.onmessage = (event) => {
    const msg = event.data;
    if (msg.jobId !== jobId) return; // 过期任务的消息一律丢弃
    if (msg.type === 'chunk') {
      state.chunks[msg.index] = msg;
    } else if (msg.type === 'progress') {
        const pct = msg.total === 0 ? 100 : Math.floor((msg.done / msg.total) * 100);
        els.progress.value = pct;
        els.progressText.textContent = `${pct}%`;
    } else if (msg.type === 'done') {
      finalizeHash(msg, algorithm, id, version);
    } else if (msg.type === 'cancelled') {
      // 取消：终止 Worker、丢弃分段缓冲，不留下部分摘要。
      terminateWorker();
      clearDigest('已取消，未保留任何部分摘要');
      log(`任务 ${jobId} 已取消，Worker 与缓冲区已释放`);
    } else if (msg.type === 'error') {
      terminateWorker();
      showDigestError(msg.message);
      log(`任务 ${jobId} 失败：${msg.message}`);
    }
  };
  state.worker.onerror = (err) => {
    terminateWorker();
    showDigestError(err.message || 'Worker 异常');
  };
  state.worker.postMessage(
    { cmd: 'hash', jobId, algorithm, chunkSize: CHUNK_SIZE, buffer: snapshot },
    [snapshot]
  );
}

function finalizeHash(msg, algorithm, sourceId, sourceVersion) {
  // 顺序拼接：严格按 index 0..n-1，缺段即失败。
  const parts = [];
  let receivedBytes = 0;
  for (let i = 0; i < msg.chunks; i++) {
    const chunk = state.chunks[i];
    if (!chunk) {
      terminateWorker();
      showDigestError(`分段 ${i} 缺失，无法顺序拼接`);
      return;
    }
    parts.push(chunk.hex);
    receivedBytes += chunk.bytes;
  }
  // 核对总长度：分段字节数之和必须等于源对象长度。
  if (receivedBytes !== msg.totalBytes) {
    terminateWorker();
    showDigestError(
      `总长度核对失败：分段合计 ${receivedBytes} ≠ 源长度 ${msg.totalBytes}`
    );
    return;
  }
  const assembled = parts.join('');
  const isEmpty = msg.totalBytes === 0;
  terminateWorker();
  els.progress.value = 100;
  els.progressText.textContent = '100%';
  showDigest(
    assembled,
    `${algorithm} · ${msg.chunks} 段顺序拼接 · 总长度 ${msg.totalBytes} B 已核对` +
      (isEmpty ? ' · 真实空内容（合法空摘要）' : '')
  );
  log(`校验完成 ${sourceId}（v${sourceVersion}）：${msg.chunks} 段拼接，长度核对通过`);
}

function cancelHash() {
  if (!state.running || !state.worker) return;
  const jobId = state.jobId;
  // 先通知 Worker 停止，再兜底终止，确保缓冲区释放。
  state.worker.postMessage({ cmd: 'cancel', jobId });
  setTimeout(() => {
    if (state.running && state.jobId === jobId) {
      terminateWorker();
      clearDigest('已取消，未保留任何部分摘要');
      log(`任务 ${jobId} 已强制终止`);
    }
  }, 300);
}

// ---------- 删除来源：先暂存当前选择 ----------

function deleteSource() {
  if (!state.source) return;
  // 新一轮数据进入内容哈希校验前，先暂存当前选择。
  const entry = {
    id: state.source.id,
    version: state.source.version,
    size: state.source.size,
    algorithm: els.algorithm.value,
    stashedAt: new Date().toLocaleTimeString(),
  };
  state.stash.push(entry);
  renderStash();
  log(`来源 ${entry.id} 已删除，当前选择已暂存（算法 ${entry.algorithm}）`);

  // 释放来源与进行中的计算。
  if (state.running) cancelHash();
  state.source = null;
  els.sourceStatus.textContent = '来源对象已删除，等待新一轮数据';
  els.btnDeleteSource.disabled = true;
  els.btnStart.disabled = true;
  clearDigest('来源已删除');
}

function renderStash() {
  els.stashList.innerHTML = '';
  for (const item of state.stash) {
    const li = document.createElement('li');
    li.textContent =
      `${item.id}（v${item.version}）· ${formatSize(item.size)} · ` +
      `${item.algorithm} · 暂存于 ${item.stashedAt}`;
    els.stashList.appendChild(li);
  }
}

// ---------- 批量校验：缺依赖只能等待，不得伪造默认结果 ----------

async function loadBatch() {
  els.btnRunBatch.disabled = true;
  try {
    const resp = await fetch(`${STUB_BASE}/api/hash-records`);
    const body = await resp.json();
    // 接口桩字段结构稳定：{ status, data: { records: [...] }, error }
    if (body.status !== 'ok') {
      throw new Error(body.error || '接口桩返回失败态');
    }
    state.batchRecords = body.data.records.map((r) => ({
      id: r.id,
      dependsOn: r.dependsOn,
      size: r.size,
      status: 'pending',
      digest: null,
    }));
    if (state.batchRecords.length === 0) {
      log('接口桩返回空态：无待校验记录（区别于故障）');
    } else {
      log(`加载 ${state.batchRecords.length} 条批量记录`);
    }
    renderBatch();
    els.btnRunBatch.disabled = state.batchRecords.length === 0;
  } catch (err) {
    log(`加载批量记录失败（故障态）：${err.message}`);
  }
}

function renderBatch() {
  els.batchBody.innerHTML = '';
  for (const rec of state.batchRecords) {
    const tr = document.createElement('tr');
    const statusText = {
      pending: '待处理',
      waiting: '等待依赖补齐',
      running: '计算中',
      done: '完成',
      failed: '失败',
    }[rec.status];
    tr.innerHTML =
      `<td>${rec.id}</td>` +
      `<td>${rec.dependsOn || '—'}</td>` +
      `<td class="status-${rec.status}">${statusText}</td>` +
      `<td>${rec.digest || '—'}</td>`;
    els.batchBody.appendChild(tr);
  }
}

async function runBatch() {
  els.btnRunBatch.disabled = true;
  const byId = new Map(state.batchRecords.map((r) => [r.id, r]));
  let remaining = state.batchRecords.filter((r) => r.status !== 'done');

  while (remaining.length > 0) {
    let progressed = false;
    for (const rec of remaining) {
      if (rec.status === 'done') continue;
      if (rec.dependsOn) {
        const dep = byId.get(rec.dependsOn);
        // 缺依赖记录：只能等待补齐，绝不伪造默认结果。
        if (!dep || dep.status !== 'done') {
          if (rec.status !== 'waiting') {
            rec.status = 'waiting';
            log(`记录 ${rec.id} 依赖 ${rec.dependsOn} 未就绪，等待补齐`);
          }
          continue;
        }
      }
      rec.status = 'running';
      renderBatch();
      try {
        rec.digest = await hashRecord(rec);
        rec.status = 'done';
        log(`记录 ${rec.id} 校验完成`);
      } catch (err) {
        rec.status = 'failed';
        rec.digest = null; // 失败不留伪摘要
        log(`记录 ${rec.id} 校验失败：${err.message}`);
      }
      progressed = true;
      renderBatch();
    }
    remaining = state.batchRecords.filter(
      (r) => r.status !== 'done' && r.status !== 'failed'
    );
    if (!progressed && remaining.length > 0) {
      // 依赖记录不存在于本批次：标记失败而非伪造结果。
      for (const rec of remaining) {
        rec.status = 'failed';
        rec.digest = null;
        log(`记录 ${rec.id} 的依赖 ${rec.dependsOn} 不存在，标记失败`);
      }
      renderBatch();
      break;
    }
  }
  els.btnRunBatch.disabled = false;
}

async function hashRecord(rec) {
  // 每条记录在浏览器内生成确定内容并整体计算，失败即抛错。
  const buffer = generateSample(rec.size);
  const digest = await crypto.subtle.digest(els.algorithm.value, buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// ---------- 事件接线 ----------

els.btnGenerate.addEventListener('click', () => {
  const size = Number(els.sampleSize.value);
  const buffer = generateSample(size);
  setSource(buffer);
  log(`生成样例对象 ${state.source.id}，大小 ${formatSize(size)}`);
  // 大对象修改后重新计算。
  startHash();
});

els.btnDeleteSource.addEventListener('click', deleteSource);
els.btnStart.addEventListener('click', startHash);
els.btnCancel.addEventListener('click', cancelHash);
els.btnLoadBatch.addEventListener('click', loadBatch);
els.btnRunBatch.addEventListener('click', runBatch);

els.algorithm.addEventListener('change', () => {
  // 算法切换：清空旧摘要；若有来源对象则按新算法重算。
  if (state.running) cancelHash();
  clearDigest(`算法已切换为 ${els.algorithm.value}，旧摘要已清空`);
  log(`算法切换为 ${els.algorithm.value}，旧摘要已清空`);
  if (state.source) startHash();
});

window.addEventListener('beforeunload', terminateWorker);
