// 测试用平台桩：模拟 fetch / URL / createImageBitmap / ImageDecoder，
// 记录所有 close 与 revoke 调用，用于断言资源被完整回收。

export class FakeBitmap {
  constructor(width, height, label = 'bitmap') {
    this.width = width;
    this.height = height;
    this.label = label;
    this.closed = false;
  }

  close() {
    this.closed = true;
  }
}

export class FakeFrame extends FakeBitmap {
  constructor(width, height) {
    super(width, height, 'frame');
  }
}

export class FakeImageDecoder {
  constructor(options) {
    this.options = options;
    this.closed = false;
    FakeImageDecoder.instances.push(this);
  }

  async decode() {
    if (FakeImageDecoder.failDecode) {
      const error = new Error('模拟 WebCodecs 解码失败');
      error.name = 'EncodingError';
      throw error;
    }
    return { image: new FakeFrame(FakeImageDecoder.frameWidth, FakeImageDecoder.frameHeight) };
  }

  close() {
    this.closed = true;
  }

  static async isTypeSupported() {
    return FakeImageDecoder.supported;
  }

  static reset() {
    FakeImageDecoder.supported = true;
    FakeImageDecoder.failDecode = false;
    FakeImageDecoder.frameWidth = 400;
    FakeImageDecoder.frameHeight = 300;
    FakeImageDecoder.instances = [];
  }
}
FakeImageDecoder.reset();

export class MockURL {
  constructor() {
    this.created = [];
    this.revoked = [];
    this.seq = 0;
  }

  createObjectURL(blob) {
    const url = `blob:mock/${++this.seq}`;
    this.created.push({ url, blob });
    return url;
  }

  revokeObjectURL(url) {
    this.revoked.push(url);
  }
}

export function makeBlob(content = [1, 2, 3], type = 'image/png') {
  return {
    type,
    size: content.length,
    async arrayBuffer() {
      return new Uint8Array(content).buffer;
    },
  };
}

export function makePlatform(overrides = {}) {
	const url = new MockURL();

  const fetchImpl = overrides.fetch || (async (source) => ({
    ok: true,
    status: 200,
    blob: async () => makeBlob(),
  }));

  const createImageBitmap = overrides.createImageBitmap || (async (source, options) => {
    if (options && options.resizeWidth) {
      return new FakeBitmap(options.resizeWidth, options.resizeHeight, 'resized');
    }
    return new FakeBitmap(source.width || 400, source.height || 300, 'native');
  });

  return {
    URL: url,
    fetch: fetchImpl,
    createImageBitmap,
    ImageDecoder: overrides.ImageDecoder === undefined ? FakeImageDecoder : overrides.ImageDecoder,
  };
}

export function failingFetch(status = 500) {
  return async () => ({
    ok: false,
    status,
    blob: async () => makeBlob(),
  });
}

// 可在运行中挂起/放行的 fetch，用于制造“解码中再取消”的时序。
export function controllableFetch() {
  const calls = [];
  const fetchImpl = (source, init) => {
    const state = { resolve: null, reject: null, signal: init && init.signal };
    calls.push(state);
    let settled = false;
    const promise = new Promise((resolve, reject) => {
      state.resolve = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      state.reject = (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
    });
    if (state.signal) {
      state.signal.addEventListener('abort', () => {
        const reason = state.signal.reason || new Error('任务已取消');
        state.reject(reason);
      });
    }
    state.promise = promise;
    return promise;
  };
  const succeed = (index = calls.length - 1) =>
    calls[index].resolve({ ok: true, status: 200, blob: async () => makeBlob() });
  const fail = (error, index = calls.length - 1) => calls[index].reject(error);
  return { fetchImpl, calls, succeed, fail };
}
