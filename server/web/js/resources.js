// ResourceBag 统一跟踪一个解码任务持有的临时资源：
// Object URL（revokeObjectURL）与可关闭对象（ImageDecoder / VideoFrame /
// ImageBitmap 等，只要实现 close() 即纳入管理）。
//
// 设计目标：
//  - 任务取消、重试、批次切换、整体释放时，绝不遗留临时地址或解码对象；
//  - 重复释放安全（close 幂等）；
//  - 不依赖 DOM，可在 Node 测试中注入 URL 接口。

export class ResourceBag {
  constructor(urlApi) {
    this._urlApi = urlApi;
    this._objectUrls = new Set();
    this._closeables = new Set();
    this._released = false;
  }

  get released() {
    return this._released;
  }

  // 为 Blob 创建 Object URL 并登记，释放时统一 revoke。
  createObjectUrl(blob) {
    if (this._released) {
      throw new Error('ResourceBag 已释放，不能再分配 Object URL');
    }
    const url = this._urlApi.createObjectURL(blob);
    this._objectUrls.add(url);
    return url;
  }

  // 登记任何带 close() 方法的解码对象。
  track(closeable) {
    if (!closeable || typeof closeable.close !== 'function') {
      throw new TypeError('track 只接受实现 close() 的对象');
    }
    if (this._released) {
      closeable.close();
      return closeable;
    }
    this._closeables.add(closeable);
    return closeable;
  }

  // 引擎中途可主动注销（例如中间位图已被替换并关闭）。
  untrack(closeable) {
    this._closeables.delete(closeable);
  }

  revoke(url) {
    if (!this._objectUrls.has(url)) {
      return;
    }
    this._objectUrls.delete(url);
    this._urlApi.revokeObjectURL(url);
  }

  release() {
    if (this._released) {
      return;
    }
    for (const closeable of this._closeables) {
      try {
        closeable.close();
      } catch {
        // 单个对象关闭失败不阻断其余资源回收。
      }
    }
    this._closeables.clear();

    for (const url of this._objectUrls) {
      try {
        this._urlApi.revokeObjectURL(url);
      } catch {
        // 与关闭逻辑一致，回收尽力而为。
      }
    }
    this._objectUrls.clear();
    this._released = true;
  }
}

// 管理多个任务的 ResourceBag，按任务 id 索引。
export class ResourceRegistry {
  constructor(urlApi) {
    this._urlApi = urlApi;
    /** @type {Map<string, ResourceBag>} */
    this._bags = new Map();
  }

  bagFor(taskId) {
    let bag = this._bags.get(taskId);
    if (!bag) {
      bag = new ResourceBag(this._urlApi);
      this._bags.set(taskId, bag);
    }
    return bag;
  }

  release(taskId) {
    const bag = this._bags.get(taskId);
    if (!bag) {
      return;
    }
    bag.release();
    this._bags.delete(taskId);
  }

  releaseAll() {
    for (const bag of this._bags.values()) {
      bag.release();
    }
    this._bags.clear();
  }
}
