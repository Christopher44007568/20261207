// 内容哈希校验 Worker：分段计算、顺序上报、支持取消。
// 协议（主线程 -> Worker）：
//   { cmd: 'hash', jobId, algorithm, chunkSize, buffer }  buffer 以 transferable 传入
//   { cmd: 'cancel', jobId }
// 协议（Worker -> 主线程）：
//   { type: 'chunk', jobId, index, hex, bytes }   每个分段的摘要，按 index 顺序
//   { type: 'progress', jobId, done, total }
//   { type: 'done', jobId, chunks, totalBytes }
//   { type: 'cancelled', jobId }
//   { type: 'error', jobId, message }

const jobs = new Map();

function toHex(buf) {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

async function runHash(jobId, algorithm, chunkSize, buffer) {
  const state = { cancelled: false };
  jobs.set(jobId, state);
  const total = buffer.byteLength;
  // 真实空内容：仍计算一个空分段，得到合法的空输入摘要，
  // 与计算失败（error 消息）严格区分。
  const chunkCount = total === 0 ? 1 : Math.ceil(total / chunkSize);
  try {
    for (let index = 0; index < chunkCount; index++) {
      if (state.cancelled) {
        cleanup(jobId);
        self.postMessage({ type: 'cancelled', jobId });
        return;
      }
      const start = index * chunkSize;
      const end = Math.min(start + chunkSize, total);
      const slice = buffer.slice(start, end);
      const digest = await self.crypto.subtle.digest(algorithm, slice);
      if (state.cancelled) {
        cleanup(jobId);
        self.postMessage({ type: 'cancelled', jobId });
        return;
      }
      self.postMessage({
        type: 'chunk',
        jobId,
        index,
        hex: toHex(digest),
        bytes: end - start,
      });
      self.postMessage({ type: 'progress', jobId, done: end, total });
      // 让出事件循环，保证 cancel 消息能被及时处理。
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    cleanup(jobId);
    self.postMessage({ type: 'done', jobId, chunks: chunkCount, totalBytes: total });
  } catch (err) {
    cleanup(jobId);
    self.postMessage({
      type: 'error',
      jobId,
      message: err && err.message ? err.message : String(err),
    });
  }
}

function cleanup(jobId) {
  jobs.delete(jobId);
}

self.onmessage = (event) => {
  const msg = event.data;
  if (msg.cmd === 'hash') {
    runHash(msg.jobId, msg.algorithm, msg.chunkSize, msg.buffer);
  } else if (msg.cmd === 'cancel') {
    const state = jobs.get(msg.jobId);
    if (state) state.cancelled = true;
  }
};
