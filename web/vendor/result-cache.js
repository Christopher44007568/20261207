import { stableStringify, fnv1a, compareVersions } from './canonical.js';

/**
 * @typedef {Object} CacheEntry
 * @property {string} key            完整缓存键（输入 + 版本 + 子任务键）
 * @property {string} id             键的短哈希 id
 * @property {unknown} input         原始输入参数
 * @property {string} version        产生该结果时的任务版本
 * @property {Record<string, string>} subKeys 共享子任务名称 -> 子任务缓存键
 * @property {string[]} sources      结果依赖的来源 id
 * @property {'pending'|'confirmed'|'error'} status
 * @property {unknown} [value]       已确认的结果值
 * @property {{message: string}} [error]
 * @property {number} createdAt
 * @property {number} [confirmedAt]
 * @property {number} [expiresAt]    绝对过期时间戳；Infinity 表示不过期
 * @property {number} attempts       执行次数（重试不重复副作用时可判断）
 * @property {string} [restoredFromVersion] 从旧版本缓存恢复时记录原版本
 */

export class ResultCache {
  constructor() {
    /** @type {Map<string, CacheEntry>} */
    this.entries = new Map();
    /** @type {Map<string, Set<string>>} 来源 id -> 依赖它的缓存键 */
    this.sourceIndex = new Map();
    /** @type {Map<string, Set<string>>} 子任务键 -> 复用它的父缓存键 */
    this.subIndex = new Map();
  }

  /**
   * 缓存键同时包含输入、版本、共享子任务键，三者任一不同都不会错误复用。
   * @param {{input: unknown, version: string, subKeys?: Record<string,string>}} spec
   * @returns {string}
   */
  static buildKey({ input, version, subKeys = {} }) {
    const body =
      'v=' +
      stableStringify(version) +
      '|in=' +
      stableStringify(input) +
      '|sub=' +
      stableStringify(subKeys);
    return fnv1a(body) + ':' + body;
  }

  /**
   * @param {string} key
   * @returns {CacheEntry | null}
   */
  get(key) {
    return this.entries.get(key) ?? null;
  }

  /**
   * 仅命中“已确认且未过期”的条目；pending/error/过期均不算命中。
   * @param {string} key
   * @param {number} [now]
   * @returns {CacheEntry | null}
   */
  getFresh(key, now = Date.now()) {
    const entry = this.entries.get(key);
    if (!entry || entry.status !== 'confirmed') return null;
    if ((entry.expiresAt ?? Infinity) <= now) return null;
    return entry;
  }

  /**
   * @param {CacheEntry} entry
   * @param {number} [now]
   * @returns {boolean}
   */
  isFresh(entry, now = Date.now()) {
    return entry.status === 'confirmed' && (entry.expiresAt ?? Infinity) > now;
  }

  /**
   * 写入进行中占位条目；取消时只移除 pending，已确认结果不受影响。
   * @param {Omit<CacheEntry,'id'|'status'|'createdAt'|'attempts'> & {ttlMs?: number}} spec
   * @returns {CacheEntry}
   */
  putPending(spec) {
    const entry = /** @type {CacheEntry} */ ({
      key: spec.key,
      id: spec.key.slice(0, 8),
      input: spec.input,
      version: spec.version,
      subKeys: spec.subKeys,
      sources: [...new Set(spec.sources ?? [])],
      status: 'pending',
      createdAt: spec.createdAt ?? Date.now(),
      expiresAt: spec.ttlMs != null ? Date.now() + spec.ttlMs : Infinity,
      attempts: 0,
    });
    this.entries.set(spec.key, entry);
    this.index(entry);
    return entry;
  }

  /**
   * 确认结果。版本防护：过期重算返回后若调用方已切换到新版本，
   * 旧结果不能覆盖新条目。
   * @param {string} key
   * @param {{value: unknown, version: string, ttlMs?: number, now?: number}} payload
   * @returns {CacheEntry | null} 被新版本挡住时返回 null
   */
  confirm(key, { value, version, ttlMs, now = Date.now() }) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (compareVersions(version, entry.version) < 0) {
      // 重算期间任务已升级，过期旧结果不允许回写覆盖。
      return null;
    }
    entry.status = 'confirmed';
    entry.value = value;
    entry.error = undefined;
    entry.confirmedAt = now;
    entry.attempts += 1;
    entry.expiresAt = ttlMs != null ? now + ttlMs : Infinity;
    return entry;
  }

  /**
   * @param {string} key
   * @param {{message: string}} error
   * @returns {CacheEntry | null}
   */
  markError(key, error) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    entry.status = 'error';
    entry.error = error;
    entry.attempts += 1;
    return entry;
  }

  /**
   * 用户取消：仅删除 pending 占位；已确认结果保留。
   * @param {string} key
   * @returns {boolean}
   */
  cancelPending(key) {
    const entry = this.entries.get(key);
    if (!entry) return false;
    if (entry.status === 'pending') {
      this.delete(key);
      return true;
    }
    return false;
  }

  /**
   * @param {string} key
   * @returns {boolean}
   */
  delete(key) {
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.deindex(entry);
    return this.entries.delete(key);
  }

  /**
   * 来源删除：同步失效所有依赖该来源的缓存（含父任务与子任务链路）。
   * @param {string[]} sourceIds
   * @returns {string[]} 被失效的缓存键
   */
  invalidateSources(sourceIds) {
    const removed = [];
    // 级联图：sourceId -> 缓存键（sourceIndex），缓存键 -> 父缓存键（subIndex）。
    const work = [...sourceIds];
    const seen = new Set();
    while (work.length) {
      const token = work.shift();
      const dependents = this.sourceIndex.get(token);
      const keys = dependents ? [...dependents] : [];
      // token 也可能本身就是缓存键（上一轮级联入队的父键）。
      if (this.entries.has(token)) keys.push(token);
      for (const key of keys) {
        if (!this.entries.has(key) || seen.has(key)) continue;
        // 复用该缓存作为共享子任务的父任务也要同步失效。
        const parents = [...(this.subIndex.get(key) ?? [])];
        this.delete(key);
        removed.push(key);
        seen.add(key);
        for (const parentKey of parents) work.push(parentKey);
      }
      seen.add(token);
    }
    return removed;
  }

  /**
   * 从旧版本恢复缓存：按条目的输入/子任务与当前注册版本重新映射缓存键，
   * 保留原始版本号并打标，供工作台独立展示与命中。
   * @param {CacheEntry[]} restored
   * @returns {{imported: number, skipped: number, keys: string[]}}
   */
  restore(restored, remapKey = null) {
    let imported = 0;
    let skipped = 0;
    const keys = [];
    for (const incoming of restored) {
      if (!incoming || !incoming.key || !incoming.version) {
        skipped += 1;
        continue;
      }
      const key = remapKey ? remapKey(incoming) : incoming.key;
      if (this.entries.has(key)) {
        skipped += 1;
        continue;
      }
      const entry = /** @type {CacheEntry} */ ({
        ...incoming,
        key,
        id: key.slice(0, 8),
        status: 'confirmed',
        restoredFromVersion: incoming.restoredFromVersion ?? incoming.version,
      });
      this.entries.set(entry.key, entry);
      this.index(entry);
      imported += 1;
      keys.push(entry.key);
    }
    return { imported, skipped, keys };
  }

  /**
   * 清理已过期条目（过期条目在被访问前不会主动删除，这里供工作台手动维护）。
   * @param {number} [now]
   * @returns {number}
   */
  pruneExpired(now = Date.now()) {
    let count = 0;
    for (const [key, entry] of [...this.entries]) {
      if (entry.status === 'confirmed' && (entry.expiresAt ?? Infinity) <= now) {
        this.delete(key);
        count += 1;
      }
    }
    return count;
  }

  /**
   * @returns {CacheEntry[]}
   */
  list() {
    return [...this.entries.values()];
  }

  /**
   * 纯数据快照（可序列化、可跨页面/旧版本恢复）。
   * @returns {{version: 1, entries: CacheEntry[]}}
   */
  snapshot() {
    return { version: 1, entries: this.list() };
  }

  /** @param {CacheEntry} entry */
  index(entry) {
    for (const sourceId of entry.sources ?? []) {
      addToIndex(this.sourceIndex, sourceId, entry.key);
    }
    for (const subKey of Object.values(entry.subKeys ?? {})) {
      addToIndex(this.subIndex, subKey, entry.key);
    }
  }

  /** @param {CacheEntry} entry */
  deindex(entry) {
    for (const sourceId of entry.sources ?? []) removeFromIndex(this.sourceIndex, sourceId, entry.key);
    for (const subKey of Object.values(entry.subKeys ?? {})) removeFromIndex(this.subIndex, subKey, entry.key);
  }
}

/**
 * @param {Map<string, Set<string>>} index
 * @param {string} token
 * @param {string} key
 */
function addToIndex(index, token, key) {
  let bucket = index.get(token);
  if (!bucket) {
    bucket = new Set();
    index.set(token, bucket);
  }
  bucket.add(key);
}

/**
 * @param {Map<string, Set<string>>} index
 * @param {string} token
 * @param {string} key
 */
function removeFromIndex(index, token, key) {
  const bucket = index.get(token);
  if (!bucket) return;
  bucket.delete(key);
  if (bucket.size === 0) index.delete(token);
}
