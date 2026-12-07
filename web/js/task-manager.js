// TaskManager owns the active reading-budget task, its recovery draft and the
// read-only history. The draft is always keyed by its original task id, so a
// recovered draft can never attach itself to a different task.

const DRAFT_PREFIX = 'reading-budget:draft:';

export class TaskManager {
  constructor(api, { storageRef = localStorage } = {}) {
    this.api = api;
    this.storageRef = storageRef;
    this.currentTask = null;
  }

  get currentTaskId() {
    return this.currentTask?.id ?? null;
  }

  get isHistoryReadOnly() {
    return this.currentTask?.status === 'completed';
  }

  // Updating the selected object / filter opens a new operation. The previous
  // task is not mutated or closed: existing operations keep running server
  // side and stay visible in the history list.
  async applyFilter(filter) {
    const task = await this.api.createTask(filter);
    this.currentTask = task;
    return task;
  }

  // Restore a task together with its temporary draft. A draft stored under
  // another task id is ignored instead of being silently reattached.
  async restore(taskId) {
    const { task, draft } = await this.api.recoverDraft(taskId);
    this.currentTask = task;
    const local = this.#readLocalDraft(taskId);
    return {
      task,
      draft: draft?.body ? draft : local,
      mismatch: Boolean(draft && draft.taskId && draft.taskId !== taskId),
    };
  }

  async refreshCurrent() {
    if (!this.currentTaskId) return null;
    this.currentTask = await this.api.getTask(this.currentTaskId);
    return this.currentTask;
  }

  // Submit only stable sets. A 409 means the epoch was invalidated (font
  // swap, visibility cycle, ...): the stale set is dropped and the task is
  // re-synced to the server epoch.
  async submitStableSnapshot(snapshot) {
    if (!this.currentTaskId || this.isHistoryReadOnly) return { accepted: false, reason: 'read-only' };
    try {
      this.currentTask = await this.api.submitSnapshot(this.currentTaskId, snapshot);
      return { accepted: true, task: this.currentTask };
    } catch (err) {
      if (err.status === 409) {
        await this.refreshCurrent();
        return { accepted: false, reason: 'stale-epoch', task: this.currentTask };
      }
      throw err;
    }
  }

  async bumpEpoch(reason) {
    if (!this.currentTaskId || this.isHistoryReadOnly) return null;
    this.currentTask = await this.api.bumpEpoch(this.currentTaskId);
    return { activeEpoch: this.currentTask.activeEpoch, reason };
  }

  async completeCurrent() {
    if (!this.currentTaskId) return null;
    this.currentTask = await this.api.completeTask(this.currentTaskId);
    this.#removeLocalDraft(this.currentTaskId);
    return this.currentTask;
  }

  async listHistory() {
    return this.api.listTasks();
  }

  async saveDraft(body, extra = {}) {
    if (!this.currentTaskId) throw new Error('no active task for draft');
    if (this.isHistoryReadOnly) {
      const err = new Error('task completed; history is read-only');
      err.status = 409;
      throw err;
    }
    const draft = {
      taskId: this.currentTaskId,
      epoch: this.currentTask.activeEpoch,
      filter: this.currentTask.filter,
      body,
      ...extra,
    };
    await this.api.saveDraft(this.currentTaskId, draft);
    this.#writeLocalDraft(this.currentTaskId, draft);
    return draft;
  }

  #readLocalDraft(taskId) {
    try {
      const raw = this.storageRef.getItem(DRAFT_PREFIX + taskId);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  #writeLocalDraft(taskId, draft) {
    this.storageRef.setItem(DRAFT_PREFIX + taskId, JSON.stringify(draft));
  }

  #removeLocalDraft(taskId) {
    this.storageRef.removeItem(DRAFT_PREFIX + taskId);
  }
}
