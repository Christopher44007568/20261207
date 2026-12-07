// 增量 NDJSON 解析器：把网络分块切成完整 JSON 行，兼容任意分包边界。

export function createNdjsonParser(onLine) {
  let buffer = '';
  return function push(chunk) {
    buffer += chunk;
    let newlineIndex = buffer.indexOf('\n');
    while (newlineIndex >= 0) {
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (line) onLine(JSON.parse(line));
      newlineIndex = buffer.indexOf('\n');
    }
  };
}

// 从 Fetch Response 读取 NDJSON 流，每行回调一个事件。
export async function readNdjsonStream(response, onEvent, { signal } = {}) {
  if (!response.body) {
    throw new Error('响应没有可读取的流');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const push = createNdjsonParser(onEvent);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      push(decoder.decode(value, { stream: true }));
    }
    push(decoder.decode());
  } finally {
    reader.releaseLock();
  }
  if (signal?.aborted) {
    const err = new DOMException('已取消', 'AbortError');
    throw err;
  }
}
