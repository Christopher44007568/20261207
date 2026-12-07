// 解码任务台控制器：
//  - 批次切换使用单调递增 epoch，旧批次的异步结果一律丢弃，绝不混入新批次；
//  - 取消通过 AbortController 终止 fetch / 解码，并回收该任务全部资源；
//  - 重试只重置并重新调度目标图片，不影响其他任务；
//  - 每个状态变化只发出对应 taskId 的事件，UI 只重算/重绘单行（缩小重算范围）；
//  - 并发槽位有限，超出的任务停留在 pending（排队中）而非直接解码。

import { Stage, createTask, isTerminal } from './task-model.js';
import { ResourceRegistry } from './resources.js';
import { decodeImageSource } from './decode-engine.js';

export class DecodeController extends EventTarget {
  constructor(platform, options = {}) {
    super();
    this._platform = platform;
    this._concurrency = options.concurrency ?? 2;
    this._running = 0;
    this._epoch = 0;
    this._batchId = null;
    /** @type {Map<string, object>} */
    this._tasks = new Map();
    /** @type {Map<string, AbortController>} */
    this._aborters = new Map();
    this._resources = new ResourceRegistry(platform.URL);
  }

  get batchId() {
    return this._batchId;
  }

  getTasks() {
    return [...this._tasks.values()];
  }

  getTask(id) {
    return this._tasks.get(id) || null;
  }

  // 切换批次：回收全部旧资源，epoch +1，让所有在途回调失效。
  loadBatch(batch) {
    this._epoch += 1;
    this._batchId = batch.id;
    this._running = 0;

    for (const abortController of this._aborters.values()) {
      abortController.abort(new Error('批次已切换'));
    }
    this._aborters.clear();
    this._resources.releaseAll();
    this._tasks.clear();

    for (const source of batch.sources) {
      const task = createTask(source.id, source);
      task.batchId = batch.id;
      this._tasks.set(task.id, task);
    }

    this.dispatchEvent(new CustomEvent('batch', {
      detail: { batchId: batch.id, epoch: this._epoch },
    }));
    this._pump();
  }

  // 用户取消：只作用于目标任务。
  cancel(taskId) {
    const task = this._tasks.get(taskId);
    if (!task || isTerminal(task.stage)) {
      return;
    }
    const abortController = this._aborters.get(taskId);
    if (abortController) {
      abortController.abort(new Error('任务已取消'));
    }
  }

  // 失败重试：只处理目标图片，attempts 之外的任务不受影响。
  retry(taskId) {
    const task = this._tasks.get(taskId);
    if (!task) {
      return;
    }
    if (task.stage !== Stage.FAILED && task.stage !== Stage.CANCELED) {
      return;
    }
    this._resetForRestart(task, Stage.PENDING);
    this._emitTask(task);
    this._pump();
  }

  // 更改尺寸：仅重算该单项。已在运行的先中止，再以新尺寸调度。
  setSize(taskId, sizePreset) {
    const task = this._tasks.get(taskId);
    if (!task || task.sizePreset === sizePreset) {
      return;
    }
    task.sizePreset = sizePreset;

    const abortController = this._aborters.get(taskId);
    if (abortController) {
      // 在途解码以「尺寸变更」原因中止；其回调用同一个 runId 识别并丢弃。
      abortController.abort(new Error('尺寸已变更'));
      // 旧运行已作废，先释放其资源并重新排队，由 pump 用新尺寸发起解码。
      this._resources.release(taskId);
      this._aborters.delete(taskId);
      this._running = Math.max(0, this._running - 1);
      task.stage = Stage.PENDING;
      task.engine = null;
      task.previewUrl = null;
      task.errorMessage = null;
      task.updatedAt = Date.now();
    } else {
      this._resetForRestart(task, Stage.PENDING);
    }
    this._emitTask(task);
    this._pump();
  }

  // 整体释放（页面卸载 / 显式清理）。
  dispose() {
    this._epoch += 1;
    for (const abortController of this._aborters.values()) {
      abortController.abort(new Error('任务台已释放'));
    }
    this._aborters.clear();
    this._resources.releaseAll();
    this._tasks.clear();
    this._running = 0;
  }

  _resetForRestart(task, stage) {
    this._resources.release(task.id);
    task.stage = stage;
    task.engine = null;
    task.previewUrl = null;
    task.naturalWidth = null;
    task.naturalHeight = null;
    task.outputWidth = null;
    task.outputHeight = null;
    task.errorMessage = null;
    task.updatedAt = Date.now();
  }

  _pump() {
    while (this._running < this._concurrency) {
      const next = this._findNextTask();
      if (!next) {
        break;
      }
      this._start(next);
    }
  }

  _findNextTask() {
    for (const task of this._tasks.values()) {
      if (task.stage === Stage.IDLE || task.stage === Stage.PENDING) {
        return task;
      }
    }
    return null;
  }

  _start(task) {
    const runEpoch = this._epoch;
    const abortController = new AbortController();
    this._aborters.set(task.id, abortController);
    this._running += 1;
    task.attempts += 1;
    task.stage = Stage.PENDING;
    this._emitTask(task);

    const bag = this._resources.bagFor(task.id);
    const signal = abortController.signal;

    decodeImageSource(
      this._platform,
      task.source,
      task.sizePreset,
      bag,
      signal,
      (stage) => {
        // 批次切换 / 释放 / 重新调度后的过期回调直接忽略。
        if (runEpoch !== this._epoch || this._aborters.get(task.id) !== abortController) {
          return;
        }
        task.stage = stage;
        task.updatedAt = Date.now();
        this._emitTask(task);
      },
    )
      .then((result) => {
        if (runEpoch !== this._epoch || this._aborters.get(task.id) !== abortController) {
          return; // 旧批次或被重试/改尺寸取代的结果，丢弃且不占用新批次。
        }
        task.stage = Stage.SUCCEEDED;
        task.engine = result.engine;
        task.naturalWidth = result.naturalWidth;
        task.naturalHeight = result.naturalHeight;
        task.outputWidth = result.outputWidth;
        task.outputHeight = result.outputHeight;
        task.previewUrl = result.previewUrl;
        task.errorMessage = null;
        task.updatedAt = Date.now();
        this._emitTask(task);
      })
      .catch((error) => {
        if (runEpoch !== this._epoch || this._aborters.get(task.id) !== abortController) {
          return;
        }
        const canceled = signal.aborted;
        task.stage = canceled ? Stage.CANCELED : Stage.FAILED;
        task.errorMessage = canceled
          ? (error && error.message) || '任务已取消'
          : (error && error.message) || String(error);
        task.previewUrl = null;
        task.updatedAt = Date.now();
        this._resources.release(task.id);
        this._emitTask(task);
      })
      .finally(() => {
        if (runEpoch === this._epoch && this._aborters.get(task.id) === abortController) {
          this._aborters.delete(task.id);
          this._running = Math.max(0, this._running - 1);
          this._pump();
        }
      });
  }

  _emitTask(task) {
    this.dispatchEvent(new CustomEvent('task', {
      detail: { taskId: task.id, stage: task.stage },
    }));
  }
}
