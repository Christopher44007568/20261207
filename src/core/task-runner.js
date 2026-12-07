import { ResultCache } from './result-cache.js';
import { compareVersions } from './canonical.js';

/**
 * @typedef {Object} RunOutcome
 * @property {'cache-hit'|'recomputed'|'replayed-restored'|'error'|'canceled'} outcome
 * @property {string} key
 * @property {string} id
 * @property {unknown} [value]
 * @property {{message: string}} [error]
 * @property {boolean} fromCache      是否直接来自缓存（与真实重算严格区分）
 * @property {string} version
 * @property {number} durationMs
 * @property {string} [restoredFromVersion]
 * @property {string} [idempotencyKey]
 */

/**
 * @typedef {Object} TaskDef
 * @property {string} name
 * @property {string} version
 * @property {number} [ttlMs]
 * @property {(ctx: ExecContext) => Promise<unknown>} exec
 * @property {(input: unknown) => Record<string, unknown>} [subInputs] 共享子任务输入
 * @property {(input: unknown, result: unknown) => string[]} [resolveSources] 结果依赖的来源
 */

/**
 * @typedef {Object} ExecContext
 * @property {unknown} input
 * @property {AbortSignal} signal
 * @property {string} idempotencyKey 透传给执行器，用于避免重复副作用
 * @property {(subName: string, subInput: unknown) => Promise<unknown>} runSub
 * @property {(subName: string, subInput: unknown) => string} subKeyOf
 */

export class TaskRunner {
  /**
   * @param {Object} options
   * @param {ResultCache} [options.cache]
   * @param {() => number} [options.now]
   */
  constructor({ cache = new ResultCache(), now = () => Date.now() } = {}) {
    this.cache = cache;
    this.now = now;
    /** @type {Map<string, TaskDef>} */
    this.tasks = new Map();
    /** @type {Map<string, Promise<RunOutcome>>} 同键在途合并，避免并发重复执行 */
    this.inFlight = new Map();
    /** @type {Map<string, AbortController>} */
    this.controllers = new Map();
    /** @type {Map<string, number>} 幂等键 -> 已成功执行次数，成功后不重复副作用 */
    this.idempotencySeen = new Map();
  }

  /** @param {TaskDef} def */
  registerTask(def) {
    this.tasks.set(def.name, def);
    return this;
  }

  /**
   * 计算某次调用的完整缓存键（输入 + 版本 + 共享子任务键）。
   * @param {string} taskName
   * @param {unknown} input
   * @returns {string}
   */
  keyOf(taskName, input) {
    const def = this.requireTask(taskName);
    const subKeys = this.resolveSubKeys(def, input);
    return ResultCache.buildKey({ input: { __task: def.name, payload: input }, version: def.version, subKeys });
  }

  /**
   * 同步递归解析共享子任务键。不同任务即使输入相同，
   * 只要子任务版本或子输入不同，得到的父键也不同，杜绝错误复用。
   * @param {TaskDef} def
   * @param {unknown} input
   * @returns {Record<string, string>}
   */
  resolveSubKeys(def, input) {
    const subSpec = def.subInputs ? def.subInputs(input) : {};
    const subKeys = {};
    for (const [subName, subInput] of Object.entries(subSpec)) {
      subKeys[subName] = this.keyOf(subName, subInput);
    }
    return subKeys;
  }

  /**
   * 执行任务。缓存命中与真实重新计算通过 outcome/fromCache 明确区分。
   * @param {string} taskName
   * @param {unknown} input
   * @param {{force?: boolean, signal?: AbortSignal} } [options]
   * @returns {Promise<RunOutcome>}
   */
  async run(taskName, input, { force = false, signal } = {}) {
    const def = this.requireTask(taskName);
    const key = this.keyOf(taskName, input);

    if (!force) {
      const fresh = this.cache.getFresh(key, this.now());
      if (fresh) {
        return this.hitOutcome(fresh);
      }
    }

    const existing = this.inFlight.get(key);
    if (existing) return existing;

    // 先注册控制器再暴露在途承诺，保证并发调用加入后立即可取消。
    const controller = new AbortController();
    this.controllers.set(key, controller);
    const promise = this.execute(def, input, key, { controller, outerSignal: signal });
    this.inFlight.set(key, promise);
    try {
      return await promise;
    } finally {
      // 仅当在途条目仍是本次承诺时才清理，避免删掉后续同键调用注册的承诺。
      if (this.inFlight.get(key) === promise) this.inFlight.delete(key);
    }
  }

  /**
   * 失败重算：仅当条目处于 error 状态才重新执行；
   * 成功条目重试直接返回缓存，不产生第二次副作用。
   * @param {string} taskName
   * @param {unknown} input
   * @returns {Promise<RunOutcome>}
   */
  async retry(taskName, input) {
    const key = this.keyOf(taskName, input);
    const entry = this.cache.get(key);
    if (entry && entry.status === 'confirmed' && this.cache.isFresh(entry, this.now())) {
      return this.hitOutcome(entry);
    }
    return this.run(taskName, input, { force: true });
  }

  /**
   * 取消进行中的调用；已确认结果不会被删除。
   * @param {string} taskName
   * @param {unknown} input
   * @returns {boolean}
   */
  cancel(taskName, input) {
    const key = this.keyOf(taskName, input);
    const controller = this.controllers.get(key);
    if (controller) controller.abort();
    return this.cache.cancelPending(key);
  }

  /**
   * @param {TaskDef} def
   * @param {unknown} input
   * @param {string} key
   * @param {{controller: AbortController, outerSignal?: AbortSignal}} control
   * @returns {Promise<RunOutcome>}
   */
  async execute(def, input, key, { controller, outerSignal }) {
    const started = this.now();
    const onOuterAbort = () => controller.abort();
    if (outerSignal) {
      if (outerSignal.aborted) controller.abort();
      else outerSignal.addEventListener('abort', onOuterAbort, { once: true });
    }

    const subSpec = def.subInputs ? def.subInputs(input) : {};
    const subKeys = this.resolveSubKeys(def, input);
    // 先落 pending 占位，包含来源与子任务信息，取消/来源失效都能即时作用到它。
    this.cache.putPending({
      key,
      input,
      version: def.version,
      subKeys,
      sources: collectInputSources(input),
      ttlMs: def.ttlMs,
      createdAt: started,
    });

    try {
      for (const [subName, subInput] of Object.entries(subSpec)) {
        const subOutcome = await this.run(subName, subInput, { signal: controller.signal });
        if (subOutcome.outcome === 'canceled' || subOutcome.outcome === 'error') {
          throw subOutcome.error
            ? new Error(subOutcome.error.message)
            : Object.assign(new Error('子任务已取消'), { name: 'AbortError' });
        }
      }

      const idempotencyKey = def.name + ':' + key.slice(0, 8);
      const alreadyDone = this.idempotencySeen.get(idempotencyKey) ?? 0;
      const value = await def.exec({
        input,
        signal: controller.signal,
        idempotencyKey: alreadyDone > 0 ? idempotencyKey + '#retry' : idempotencyKey,
        runSub: (subName, subInput) => this.run(subName, subInput, { signal: controller.signal }).then((o) => o.value),
        subKeyOf: (subName, subInput) => this.keyOf(subName, subInput),
      });

      const sources = def.resolveSources
        ? def.resolveSources(input, value)
        : collectInputSources(input);
      const entry = this.cache.get(key);
      if (entry) {
        entry.sources = [...new Set(sources)];
        this.cache.deindex(entry);
        this.cache.index(entry);
      }
      const entryAtConfirm = this.cache.get(key);
      const confirmed = this.cache.confirm(key, {
        value,
        // 重算期间任务版本可能已升级：以条目记录的版本为准做防护，
        // 升级后的新键与旧键不同，天然互不覆盖。
        version: entryAtConfirm ? entryAtConfirm.version : def.version,
        ttlMs: def.ttlMs,
        now: this.now(),
      });
      if (!confirmed) {
        return {
          outcome: 'error',
          key,
          id: key.slice(0, 8),
          error: { message: '结果被新版本防护拦截，未覆盖缓存' },
          fromCache: false,
          version: def.version,
          durationMs: this.now() - started,
        };
      }
      this.idempotencySeen.set(idempotencyKey, alreadyDone + 1);
      return {
        outcome: 'recomputed',
        key,
        id: key.slice(0, 8),
        value,
        fromCache: false,
        version: def.version,
        durationMs: this.now() - started,
        idempotencyKey,
      };
    } catch (err) {
      if (isAbortError(err)) {
        this.cache.cancelPending(key);
        return {
          outcome: 'canceled',
          key,
          id: key.slice(0, 8),
          fromCache: false,
          version: def.version,
          durationMs: this.now() - started,
        };
      }
      this.cache.markError(key, { message: messageOf(err) });
      return {
        outcome: 'error',
        key,
        id: key.slice(0, 8),
        error: { message: messageOf(err) },
        fromCache: false,
        version: def.version,
        durationMs: this.now() - started,
      };
    } finally {
      if (outerSignal) outerSignal.removeEventListener('abort', onOuterAbort);
      this.controllers.delete(key);
    }
  }

  /**
   * 升级任务版本：旧版本缓存保留但不再被新键命中（键内含版本）。
   * @param {string} taskName
   * @param {string} newVersion
   */
  bumpVersion(taskName, newVersion) {
    const def = this.requireTask(taskName);
    if (compareVersions(newVersion, def.version) <= 0) {
      throw new Error('新版本必须高于当前版本 ' + def.version);
    }
    def.version = newVersion;
  }

  /** @param {import('./result-cache.js').CacheEntry} entry */
  hitOutcome(entry) {
    return {
      outcome: entry.restoredFromVersion ? 'replayed-restored' : 'cache-hit',
      key: entry.key,
      id: entry.id,
      value: entry.value,
      fromCache: true,
      version: entry.version,
      restoredFromVersion: entry.restoredFromVersion,
      durationMs: 0,
    };
  }

  /** @param {string} name */
  requireTask(name) {
    const def = this.tasks.get(name);
    if (!def) throw new Error('未注册的任务: ' + name);
    return def;
  }
}

/**
 * 输入中约定 sourceId / sourceIds 字段即代表来源依赖。
 * @param {unknown} input
 * @returns {string[]}
 */
export function collectInputSources(input) {
  if (!input || typeof input !== 'object') return [];
  const record = /** @type {Record<string, unknown>} */ (input);
  const ids = [];
  if (typeof record.sourceId === 'string') ids.push(record.sourceId);
  if (Array.isArray(record.sourceIds)) ids.push(...record.sourceIds.filter((x) => typeof x === 'string'));
  return [...new Set(ids)];
}

/** @param {unknown} err */
function isAbortError(err) {
  return (
    (err && typeof err === 'object' && 'name' in err && err.name === 'AbortError') ||
    (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError')
  );
}

/** @param {unknown} err */
function messageOf(err) {
  if (err instanceof Error) return err.message;
  return String(err);
}
