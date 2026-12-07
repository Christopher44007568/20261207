// 与 Go 接口桩通信的薄封装。
// 本地桩会阻断一切外网访问；这里的错误必须携带可读信息，
// UI 收到后渲染失败面板（含重试按钮），而不是把失败误显示为空列表。

export class ApiClient {
  constructor(baseUrl = '') {
    this._baseUrl = baseUrl.replace(/\/$/, '');
  }

  async fetchManifest(batchId) {
    const path = batchId
      ? `/api/manifest?batch=${encodeURIComponent(batchId)}`
      : '/api/manifest';
    let response;
    try {
      response = await fetch(this._baseUrl + path, {
        headers: { Accept: 'application/json' },
      });
    } catch (error) {
      throw new Error(`无法连接解码接口（${error.message}）`);
    }
    if (!response.ok) {
      throw new Error(`清单请求失败：HTTP ${response.status}`);
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new Error('清单响应不是合法 JSON');
    }
    if (!payload || !Array.isArray(payload.sources)) {
      throw new Error('清单格式错误：缺少 sources 数组');
    }
    return payload;
  }
}
