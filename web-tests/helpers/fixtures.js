// Deterministic mirror of internal/schedule/fixture.go for Node tests.
// Timestamps are fixed instants in the +08:00 fixture day (2026-12-07).

export const RESOURCES = [
  { id: 'res-studio-a', name: '摄影棚 A', kind: 'studio' },
  { id: 'res-meeting-1', name: '一号会议室', kind: 'meeting-room' },
  { id: 'res-edit-bay', name: '剪辑工位 B', kind: 'edit-bay' },
  { id: 'res-rehearsal', name: '排练厅', kind: 'rehearsal-hall' },
];

const t = (hour, minute = 0) => `2026-12-07T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+08:00`;

export const EVENTS = [
  { id: 'evt-01', title: '晨光产品片 · 主镜头拍摄', resourceId: 'res-studio-a', resourceName: '摄影棚 A', category: '拍摄', status: 'confirmed', startAt: t(8), endAt: t(9, 30), priority: 'high' },
  { id: 'evt-02', title: '棚内口播补拍', resourceId: 'res-studio-a', resourceName: '摄影棚 A', category: '拍摄', status: 'confirmed', startAt: t(9), endAt: t(10), priority: 'high' },
  { id: 'evt-03', title: '灯光调整与试拍', resourceId: 'res-studio-a', resourceName: '摄影棚 A', category: '拍摄', status: 'pending', startAt: t(9, 30), endAt: t(10, 30), priority: 'normal' },
  { id: 'evt-04', title: '特写镜头加拍', resourceId: 'res-studio-a', resourceName: '摄影棚 A', category: '拍摄', status: 'pending', startAt: t(10, 15), endAt: t(11, 30), priority: 'normal' },
  { id: 'evt-05', title: '素材回看与场记核对', resourceId: 'res-studio-a', resourceName: '摄影棚 A', category: '拍摄', status: 'completed', startAt: t(13), endAt: t(14), priority: 'low' },
  { id: 'evt-06', title: '每日站会', resourceId: 'res-meeting-1', resourceName: '一号会议室', category: '会议', status: 'completed', startAt: t(8, 30), endAt: t(9, 30), priority: 'normal' },
  { id: 'evt-07', title: '客户方案评审', resourceId: 'res-meeting-1', resourceName: '一号会议室', category: '会议', status: 'confirmed', startAt: t(9, 30), endAt: t(11), priority: 'high' },
  { id: 'evt-08', title: '预算沟通', resourceId: 'res-meeting-1', resourceName: '一号会议室', category: '会议', status: 'pending', startAt: t(10, 30), endAt: t(11, 30), priority: 'normal' },
  { id: 'evt-09', title: '周度排期同步', resourceId: 'res-meeting-1', resourceName: '一号会议室', category: '会议', status: 'confirmed', startAt: t(14), endAt: t(15, 30), priority: 'normal' },
  { id: 'evt-10', title: '粗剪交付', resourceId: 'res-edit-bay', resourceName: '剪辑工位 B', category: '后期', status: 'confirmed', startAt: t(9), endAt: t(12), priority: 'high' },
  { id: 'evt-11', title: '字幕校对', resourceId: 'res-edit-bay', resourceName: '剪辑工位 B', category: '后期', status: 'pending', startAt: t(10), endAt: t(11), priority: 'normal' },
  { id: 'evt-12', title: '混音终审', resourceId: 'res-edit-bay', resourceName: '剪辑工位 B', category: '后期', status: 'pending', startAt: t(15), endAt: t(17), priority: 'high' },
  { id: 'evt-13', title: '晚会节目排练', resourceId: 'res-rehearsal', resourceName: '排练厅', category: '排练', status: 'confirmed', startAt: t(10), endAt: t(12), priority: 'normal' },
  { id: 'evt-14', title: '走位与灯光合成', resourceId: 'res-rehearsal', resourceName: '排练厅', category: '排练', status: 'pending', startAt: t(11), endAt: t(12, 30), priority: 'normal' },
  { id: 'evt-15', title: '带妆彩排联排', resourceId: 'res-rehearsal', resourceName: '排练厅', category: '排练', status: 'confirmed', startAt: t(16), endAt: t(18), priority: 'high' },
];

export const DESCRIPTOR = {
  stageId: 'multi-density-grid',
  stageName: '多密度排期网格',
  source: { id: 'src-sched-fixture', kind: 'go-request-proxy', label: 'Go 请求代理固定样例', uri: 'fixture://sched-grid/multi-density/v1.3.0', removed: false },
  version: 'sched-grid/v1.3.0',
  failureNode: 'build-layout',
  failureNodes: ['resolve-source', 'normalize-fields', 'build-layout', 'confirm-schedule'],
  fieldSet: ['id', 'title', 'resourceId', 'resourceName', 'category', 'status', 'startAt', 'endAt', 'priority'],
};

export function gridEnvelope(overrides = {}) {
  return {
    requestId: 'req-test-0001',
    stageId: DESCRIPTOR.stageId,
    stageName: DESCRIPTOR.stageName,
    source: DESCRIPTOR.source,
    version: DESCRIPTOR.version,
    failureNode: DESCRIPTOR.failureNode,
    fieldSet: DESCRIPTOR.fieldSet,
    density: 'standard',
    window: { start: '2026-12-07T08:00:00+08:00', end: '2026-12-07T20:00:00+08:00' },
    resources: RESOURCES,
    events: EVENTS,
    history: [],
    confirmation: null,
    generatedAt: '2026-12-07T10:00:00+08:00',
    ...overrides,
  };
}

export function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    _map: map,
  };
}

// Deferred fake API: each call records args and returns a controllable promise.
export function createFakeApi(envelope = gridEnvelope()) {
  const calls = [];
  const api = {
    calls,
    descriptor: DESCRIPTOR,
    grid: envelope,
    delayMs: 0,
    async fetchDescriptor({ omit = '' } = {}) {
      calls.push({ method: 'fetchDescriptor', omit });
      const desc = structuredClone(this.descriptor);
      if (omit.includes('source')) desc.source = {};
      if (omit.includes('version')) desc.version = '';
      if (omit.includes('failureNode')) desc.failureNode = '';
      return { data: desc, dataSource: desc.source?.uri || 'fixture', version: desc.version, requestId: 'desc' };
    },
    async fetchGrid(args = {}) {
      calls.push({ method: 'fetchGrid', ...args });
      if (this.delayMs) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
      if (args.fail) {
        const err = new Error(`注入失败 ${args.fail}`);
        err.code = 'NODE_FAILURE';
        err.failureNode = args.fail;
        err.atStep = args.fail;
        err.dataSource = DESCRIPTOR.source.uri;
        err.status = 500;
        throw err;
      }
      return { data: structuredClone(this.grid), dataSource: DESCRIPTOR.source.uri, version: DESCRIPTOR.version, requestId: this.grid.requestId, token: args.token };
    },
    async removeSource(id) {
      calls.push({ method: 'removeSource', id });
      this.grid.source = { ...this.grid.source, removed: true };
      return { removed: { id }, sources: [] };
    },
    async reset() {
      calls.push({ method: 'reset' });
      this.grid = gridEnvelope();
      return { reset: true };
    },
  };
  return api;
}
