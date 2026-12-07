import { ResultCache } from './result-cache.js';
import { TaskRunner } from './task-runner.js';

/**
 * @typedef {import('./task-runner.js').RunOutcome} RunOutcome
 * @typedef {import('./result-cache.js').CacheEntry} CacheEntry
 */

/**
 * 批量结果严格分两类展示：
 *  - restoredHits：直接回放旧版本缓存，未重新计算
 *  - recomputed：缓存不可用（缺失/过期/被来源失效）后的真实重算
 * @typedef {Object} BatchResult
 * @property {RunOutcome[]} restoredHits
 * @property {RunOutcome[]} recomputed
 * @property {RunOutcome[]} errors
 * @property {RunOutcome[]} canceled
 */

export class Workbench {
  /**
   * @param {Object} [options]
   * @param {ResultCache} [options.cache]
   * @param {() => number} [options.now]
   */
  constructor({ cache = new ResultCache(), now = () => Date.now() } = {}) {
    this.cache = cache;
    this.runner = new TaskRunner({ cache, now });
    this.now = now;
  }

  /** @param {import('./task-runner.js').TaskDef} def */
  registerTask(def) {
    this.runner.registerTask(def);
    return this;
  }

  /** @param {string} name @param {string} version */
  bumpVersion(name, version) {
    this.runner.bumpVersion(name, version);
  }

  /** @param {string} name @param {unknown} input */
  run(name, input, options) {
    return this.runner.run(name, input, options);
  }

  /** @param {string} name @param {unknown} input */
  retry(name, input) {
    return this.runner.retry(name, input);
  }

  /** @param {string} name @param {unknown} input */
  cancel(name, input) {
    return this.runner.cancel(name, input);
  }

  /** @param {string[]} sourceIds */
  deleteSources(sourceIds) {
    return this.cache.invalidateSources(sourceIds);
  }

  /**
   * 从旧版本快照恢复缓存后再批量处理；两类结果独立返回，便于 UI 分区展示。
   * @param {string} taskName
   * @param {{entries: CacheEntry[]}} snapshot
   * @param {unknown[]} inputs
   * @returns {Promise<BatchResult>}
   */
  async restoreAndBatch(taskName, snapshot, inputs) {
    const def = this.runner.requireTask(taskName);
    const restoreReport = this.cache.restore(
      snapshot.entries ?? [],
      // 旧版本条目按当前任务版本重建键，使其可被当前调用命中；
      // 原始版本号保留在 restoredFromVersion 中，UI 可区分回放与重算。
      (entry) =>
        ResultCache.buildKey({
          input: { __task: taskName, payload: entry.input },
          version: def.version,
          // 子任务键按当前注册的子任务版本/输入重新解析，保证与真实调用同键。
          subKeys: this.runner.resolveSubKeys(def, entry.input),
        }),
    );
    const outcomes = [];
    for (const input of inputs) {
      // 恢复进来的条目带 restoredFromVersion，命中时 outcome 为 replayed-restored；
      // 其余情况进入真实重算，二者不会混在同一桶里。
      outcomes.push(await this.runner.run(taskName, input));
    }
    return this.partition(outcomes, restoreReport);
  }

  /**
   * 普通批量处理同样按命中/重算/失败/取消分桶。
   * @param {string} taskName
   * @param {unknown[]} inputs
   * @returns {Promise<BatchResult>}
   */
  async batch(taskName, inputs) {
    const outcomes = [];
    for (const input of inputs) {
      outcomes.push(await this.runner.run(taskName, input));
    }
    return this.partition(outcomes, null);
  }

  /**
   * @param {RunOutcome[]} outcomes
   * @param {{imported: number, skipped: number, keys: string[]} | null} restoreReport
   * @returns {BatchResult}
   */
  partition(outcomes, restoreReport) {
    const result = {
      restoredHits: [],
      recomputed: [],
      errors: [],
      canceled: [],
      restoreReport,
    };
    for (const outcome of outcomes) {
      if (outcome.outcome === 'replayed-restored') result.restoredHits.push(outcome);
      else if (outcome.outcome === 'recomputed') result.recomputed.push(outcome);
      else if (outcome.outcome === 'error') result.errors.push(outcome);
      else if (outcome.outcome === 'canceled') result.canceled.push(outcome);
      else result.restoredHits.push(outcome); // 普通 cache-hit 也归入缓存命中桶
    }
    return result;
  }

  /** @returns {{version: number, entries: CacheEntry[]}} */
  snapshot() {
    return this.cache.snapshot();
  }
}
