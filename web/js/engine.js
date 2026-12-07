// Arbitration engine: priority queue + lock-version arbitration over the
// IndexedDB storage port. Pure orchestration with injected clock/bus/
// transport so the same code runs in the browser and under node --test.

import { uuid, backoffDelay } from './util.js';
import { LockManager, LockBusyError } from './locks.js';

export const Priority = { HIGH: 'high', LOW: 'low' };

export const Status = {
  QUEUED: 'queued',
  CLAIMED: 'claimed',
  LOCKED: 'locked',
  EXECUTING: 'executing',
  RETRY_WAIT: 'retry_wait',
  CONFLICT: 'conflict',
  DELIVERED: 'delivered',
  CANCELED: 'canceled',
  FAILED: 'failed',
};

const ACTIVE_STATUSES = new Set([Status.CLAIMED, Status.LOCKED, Status.EXECUTING]);
const TERMINAL_STATUSES = new Set([Status.DELIVERED, Status.CANCELED, Status.FAILED]);

export class Arbiter {
  constructor(options) {
    const {
      db, bus, transport, tabId,
      clock = () => Date.now(),
      leaseMs = 5000,
      agingStepMs = 4000,
      starveMs = 10000,
      maxAttempts = 5,
      tickIntervalMs = 200,
      webLocks,
    } = options;
    this.db = db;
    this.bus = bus;
    this.transport = transport;
    this.tabId = tabId;
    this.clock = clock;
    this.leaseMs = leaseMs;
    this.agingStepMs = agingStepMs;
    this.starveMs = starveMs;
    this.maxAttempts = maxAttempts;
    this.tickIntervalMs = tickIntervalMs;

    this.locks = new LockManager({ db, bus, tabId, clock, leaseMs, webLocks });
    /** @type {Set<Promise<void>>} */
    this.running = new Set();
    this.runningTargets = new Set();
    this.stopping = false;
    this._timer = null;
    this._tickInFlight = false;

    // View-generation guard for rapid target switching.
    this.viewEpoch = 0;
    this.activeTarget = null;
    // Latest final-confirmation request version per target; older responses
    // are archived as read-only records instead of mutating state.
    this.latestConfirmVersion = new Map();
  }

  start() {
    this.locks.startHeartbeat(1000);
    if (this._timer) clearInterval(this._timer);
    this._timer = setInterval(() => {
      this.tick().catch((err) => console.warn('[engine] tick failed', err));
    }, this.tickIntervalMs);
    if (typeof this._timer.unref === 'function') this._timer.unref();
    this.kick();
  }

  stop() {
    this.stopping = true;
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    this.locks.stopHeartbeat();
  }

  kick() {
    queueMicrotask(() => {
      this.tick().catch((err) => console.warn('[engine] kick failed', err));
    });
  }

  async idle() {
    while (this.running.size > 0) {
      await Promise.allSettled([...this.running]);
    }
  }

  async nextVersion() {
    return this.db.tx(['meta'], 'readwrite', async ({ meta }) => {
      const current = await meta.get('seq');
      const value = (current?.value || 0) + 1;
      await meta.put('seq', { key: 'seq', value });
      return value;
    });
  }

  async log(type, message, data = {}) {
    const id = uuid('evt');
    const event = { id, ts: this.clock(), type, message, ...data };
    await this.db.put('journal', id, event);
    this.bus.emit({ type: 'journal', event });
    return event;
  }

  async updateRequest(id, patch) {
    const current = await this.db.get('requests', id);
    if (!current) return null;
    const next = { ...current, ...patch, updatedAt: this.clock() };
    await this.db.put('requests', id, next);
    this.bus.emit({ type: 'request-changed', id });
    return next;
  }

  // ----- Queue identity -------------------------------------------------

  async registerIdentity() {
    const now = this.clock();
    await this.db.put('identities', this.tabId, {
      tabId: this.tabId, startedAt: now, heartbeatAt: now, state: 'active',
    });
    try {
      await this.transport.heartbeatIdentity?.(this.tabId, []);
    } catch {
      // Service may be offline; IndexedDB identity is authoritative locally.
    }
  }

  async heartbeatIdentity(targets = []) {
    const identity = await this.db.get('identities', this.tabId);
    if (identity) {
      await this.db.put('identities', this.tabId, { ...identity, heartbeatAt: this.clock(), state: 'active' });
    } else {
      await this.registerIdentity();
    }
    try {
      await this.transport.heartbeatIdentity?.(this.tabId, targets);
    } catch {
      // ignore service outage for heartbeat
    }
  }

  // Release this tab's queue identity: locks, claims and identity record.
  async releaseIdentity(reason = 'manual') {
    await this.locks.releaseAll();
    const now = this.clock();
    const existing = await this.db.get('identities', this.tabId);
    const identity = existing || { tabId: this.tabId, startedAt: now };
    await this.db.put('identities', this.tabId, {
      ...identity, state: 'released', releasedAt: now, heartbeatAt: now, releaseReason: reason,
    });
    const requests = await this.db.all('requests');
    for (const req of requests) {
      if (req.ownerTab === this.tabId && ACTIVE_STATUSES.has(req.status)) {
        await this.updateRequest(req.id, {
          status: Status.QUEUED, ownerTab: null, claimedAt: null,
          cancelRequested: false,
        });
      }
    }
    this.bus.emit({ type: 'identity-released', tabId: this.tabId, reason });
    await this.log('identity-released', `标签 ${this.tabId} 释放队列身份（${reason}），其在途请求重新排队，requestId 幂等保证不重复写入`, { tabId: this.tabId, reason });
    try {
      await this.transport.releaseIdentity?.(this.tabId);
    } catch {
      // beacon/fetch best effort
    }
  }

  async shutdown() {
    this.stop();
    try {
      await this.releaseIdentity('page-close');
    } catch (err) {
      console.warn('[engine] shutdown release failed', err);
    }
  }

  // ----- Request intake -------------------------------------------------

  async enqueue(input) {
    const now = this.clock();
    const requestVersion = input.requestVersion ?? await this.nextVersion();
    const requestId = input.requestId || input.id || uuid('w');
    const req = {
      id: input.id || uuid('req'),
      requestId,
      opId: input.opId || requestId,
      target: input.target,
      kind: input.kind || 'write',
      priority: input.priority || Priority.LOW,
      content: input.content ?? '',
      baseRev: input.baseRev ?? null,
      requestVersion,
      final: Boolean(input.final),
      mergeOf: input.mergeOf || null,
      tabId: this.tabId,
      status: Status.QUEUED,
      attempts: 0,
      createdAt: input.createdAt || now,
      updatedAt: now,
      nextAttemptAt: now,
      lastError: null,
      conflictId: null,
      receipt: null,
      committedRev: null,
    };
    await this.db.put('requests', req.id, req);
    await this.log(
      'request-enqueued',
      `入队 ${req.kind}「${req.target}」优先级=${req.priority === Priority.HIGH ? '高' : '低'} v${requestVersion}`,
      { requestId: req.id, target: req.target, priority: req.priority, requestVersion },
    );
    this.bus.emit({ type: 'request-changed', id: req.id });
    this.kick();
    return req;
  }

  async cancelRequest(id) {
    const req = await this.db.get('requests', id);
    if (!req || TERMINAL_STATUSES.has(req.status)) return req;
    if (req.status === Status.EXECUTING) {
      this.transport.cancelOp?.(req.opId || req.requestId).catch(() => {});
      await this.updateRequest(id, { cancelRequested: true });
      await this.log('request-cancel-requested', `请求 ${id} 正在执行，已向本地服务发送独立取消（opId=${req.opId}）`, { id });
    } else if (req.status === Status.CLAIMED || req.status === Status.LOCKED) {
      await this.updateRequest(id, { cancelRequested: true });
    } else {
      await this.updateRequest(id, { status: Status.CANCELED });
      await this.log('request-canceled', `请求 ${id} 已取消（尚未进入执行）`, { id });
    }
    this.kick();
    return this.db.get('requests', id);
  }

  async retryRequest(id) {
    const req = await this.db.get('requests', id);
    if (!req || ![Status.FAILED, Status.RETRY_WAIT, Status.CANCELED].includes(req.status)) return req;
    const patch = {
      status: Status.QUEUED, nextAttemptAt: this.clock(), lastError: null,
      cancelRequested: false, manualRetry: true,
    };
    // A canceled Go op is terminal server-side; start a fresh op identity but
    // keep the same requestId so the IndexedDB ledger still dedupes writes.
    if (req.status === Status.CANCELED) {
      patch.opId = `${req.requestId}:retry-${Date.now().toString(36)}`;
    }
    await this.updateRequest(id, patch);
    await this.log('manual-retry', `手动重试请求 ${id}，复用 requestId=${req.requestId}`, { id });
    this.kick();
    return this.db.get('requests', id);
  }

  // ----- Scheduling -----------------------------------------------------

  // Arbitration score: lower wins. High priority starts ahead of fresh low
  // drafts; aging promotes waiting lows one step per agingStepMs, and the
  // starvation ceiling forces any request waiting past starveMs to the top.
  score(req, now) {
    const wait = Math.max(0, now - req.createdAt);
    if (wait >= this.starveMs) return -1;
    const base = req.priority === Priority.HIGH ? 0 : 1;
    const boost = Math.floor(wait / this.agingStepMs);
    return base - boost;
  }

  pickNext(list, now) {
    return [...list].sort((a, b) => {
      const sa = this.score(a, now);
      const sb = this.score(b, now);
      if (sa !== sb) return sa - sb;
      if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })[0];
  }

  async reap() {
    await this.locks.reapStale();
    const now = this.clock();
    const identities = await this.db.all('identities');
    const alive = new Set(
      identities
        .filter((i) => i.state === 'active' && now - (i.heartbeatAt || i.startedAt || 0) < this.leaseMs)
        .map((i) => i.tabId),
    );
    const requests = await this.db.all('requests');
    for (const req of requests) {
      if (
        req.ownerTab && req.ownerTab !== this.tabId &&
        ACTIVE_STATUSES.has(req.status) && !alive.has(req.ownerTab)
      ) {
        await this.updateRequest(req.id, {
          status: Status.QUEUED, ownerTab: null, claimedAt: null,
          cancelRequested: false,
        });
        await this.log(
          'claim-reclaimed',
          `失效标签 ${req.ownerTab} 的在途请求 ${req.id} 被回收重排；requestId=${req.requestId} 幂等，重试不会重复写入`,
          { id: req.id, ownerTab: req.ownerTab },
        );
      }
    }
  }

  async tick() {
    if (this.stopping || this._tickInFlight) return;
    this._tickInFlight = true;
    try {
      await this.reap();
      const now = this.clock();
      const requests = await this.db.all('requests');
      for (const req of requests) {
        if (req.status === Status.RETRY_WAIT && (req.nextAttemptAt || 0) <= now) {
          await this.updateRequest(req.id, { status: Status.QUEUED });
        }
      }
      const runnable = (await this.db.all('requests')).filter((r) => r.status === Status.QUEUED);
      const byTarget = new Map();
      for (const req of runnable) {
        if (!byTarget.has(req.target)) byTarget.set(req.target, []);
        byTarget.get(req.target).push(req);
      }
      for (const [target, list] of byTarget) {
        if (this.runningTargets.has(target)) continue;
        const chosen = this.pickNext(list, this.clock());
        if (!chosen) continue;
        const claimed = await this.claim(chosen.id);
        if (!claimed) continue;
        this.runningTargets.add(target);
        let promise;
        promise = (async () => {
          try {
            await this.runRequest(chosen.id);
          } catch (err) {
            console.warn('[engine] runRequest crashed', chosen.id, err);
          } finally {
            this.runningTargets.delete(target);
            this.running.delete(promise);
            this.kick();
          }
        })();
        this.running.add(promise);
      }
    } finally {
      this._tickInFlight = false;
    }
  }

  async claim(id) {
    return this.db.tx(['requests'], 'readwrite', async ({ requests }) => {
      const current = await requests.get(id);
      if (!current || current.status !== Status.QUEUED) return false;
      await requests.put(id, {
        ...current, status: Status.CLAIMED, ownerTab: this.tabId, claimedAt: this.clock(),
      });
      return true;
    });
  }

  summarize(env, rev = null) {
    const record = env?.payload?.record || null;
    return {
      ok: Boolean(env?.ok),
      kind: env?.kind || null,
      opId: env?.opId || null,
      requestVersion: env?.requestVersion ?? null,
      servedVersion: env?.servedVersion ?? (record?.lockVersion ?? rev),
      serverTs: env?.serverTs || null,
      content: record?.content ?? null,
      error: env?.error || null,
    };
  }

  async archiveReadonly(record) {
    const id = uuid('ro');
    const entry = { id, archivedAt: this.clock(), ...record };
    await this.db.put('readonly', id, entry);
    await this.log('readonly-archived', record.message || '旧代次结果转为只读记录', { readonlyId: id, target: record.target, reason: record.reason });
    this.bus.emit({ type: 'readonly-added', id });
    return entry;
  }

  // View target switching: bump the generation epoch. Every interactive read
  // captures the epoch it started in; a response from an older epoch is
  // archived as a read-only record and never touches the active view.
  switchTarget(target) {
    if (target !== this.activeTarget) this.viewEpoch += 1;
    this.activeTarget = target;
    this.bus.emit({ type: 'view-changed', target, epoch: this.viewEpoch });
    return this.viewEpoch;
  }

  async viewRead(target) {
    const epoch = this.viewEpoch;
    const version = await this.nextVersion();
    const opId = uuid('viewop');
    let env;
    try {
      env = await this.transport.execute({
        opId, requestId: opId, requestVersion: version, target,
        kind: 'read', priority: Priority.LOW, content: '', baseVersion: 0, tabId: this.tabId,
      });
    } catch (err) {
      return { accepted: false, error: { code: 'transport_error', message: String(err?.message || err) } };
    }
    if (epoch !== this.viewEpoch || target !== this.activeTarget) {
      const record = await this.archiveReadonly({
        kind: 'late_view_result', reason: 'target_switched', target,
        epoch, currentEpoch: this.viewEpoch, requestVersion: version,
        message: `切换目标后到达的「${target}」读取结果（代次 ${epoch} → ${this.viewEpoch}）转为只读`,
        summary: this.summarize(env), envelope: env,
      });
      return { accepted: false, archived: true, record };
    }
    if (version < (this.latestConfirmVersion.get(target) || 0)) {
      const record = await this.archiveReadonly({
        kind: 'late_response', reason: 'late_after_confirmation', target,
        epoch, requestVersion: version,
        message: `最终确认 v${this.latestConfirmVersion.get(target)} 已提交，后到的 v${version} 响应转为只读`,
        summary: this.summarize(env), envelope: env,
      });
      return { accepted: false, archived: true, record };
    }
    return { accepted: true, env, version };
  }

  // User's explicit final confirmation: high priority and a fresh version that
  // outranks any late in-flight response for the same target.
  async confirmWrite(target, content, baseRev) {
    const requestVersion = await this.nextVersion();
    this.latestConfirmVersion.set(target, requestVersion);
    return this.enqueue({
      target, kind: 'write', priority: Priority.HIGH, content, baseRev,
      final: true, requestVersion,
    });
  }

  // Conflict resolution: the user's chosen/merged content becomes a fresh high
  // priority merge request. The conflict stays pending until that request
  // commits, then both the conflict and the original request are closed.
  async submitMerge(conflictId, content) {
    const conflict = await this.db.get('conflicts', conflictId);
    if (!conflict || conflict.status !== 'pending') return null;
    const existing = await this.db.get('requests', `merge-req:${conflictId}`);
    if (existing && [Status.QUEUED, Status.CLAIMED, Status.LOCKED, Status.EXECUTING, Status.RETRY_WAIT].includes(existing.status)) {
      return existing;
    }
    const doc = await this.db.get('docs', conflict.target);
    const baseRev = doc?.rev ?? conflict.currentRev;
    const requestId = `merge:${conflictId}`;
    const req = await this.enqueue({
      id: `merge-req:${conflictId}`, requestId, opId: requestId,
      target: conflict.target, kind: 'write', priority: Priority.HIGH,
      content, baseRev, final: true, mergeOf: conflictId,
    });
    this.latestConfirmVersion.set(conflict.target, req.requestVersion);
    return req;
  }

  // Simulate a write committed by another tab (used by the conflict demo and
  // E2E). Bumps the authoritative IndexedDB version and broadcasts the event.
  async simulateRemoteWrite(target, content, writerTab = 'tab-other') {
    const now = this.clock();
    const record = await this.db.tx(['docs', 'versions'], 'readwrite', async ({ docs, versions }) => {
      const doc = await docs.get(target);
      const rev = (doc?.rev || 0) + 1;
      const next = {
        target, content, rev, updatedAt: now, lastWriteAt: now,
        writerTab, requestVersion: null, simulated: true,
      };
      await docs.put(target, next);
      await versions.put(`${target}@v${rev}`, {
        id: `${target}@v${rev}`, target, rev, content, updatedAt: now,
        writerTab, simulated: true,
      });
      return next;
    });
    await this.log('remote-write', `模拟其他标签页写入「${target}」→ v${record.rev}`, { target, rev: record.rev });
    this.bus.emit({ type: 'remote-write', target, rev: record.rev });
    return record;
  }

  async runRequest(id) {
    const first = await this.db.get('requests', id);
    if (!first || first.status === Status.CANCELED) return;

    try {
      await this.locks.withTargetLock(first.target, id, async () => {
        const req = await this.db.get('requests', id);
        if (!req || req.status === Status.CANCELED) return;
        if (req.cancelRequested) {
          await this.updateRequest(id, { status: Status.CANCELED });
          await this.log('request-canceled', `请求 ${id} 在加锁后执行前被取消`, { id });
          return;
        }

        await this.updateRequest(id, { status: Status.LOCKED });
        const doc = await this.db.get('docs', req.target);
        const currentRev = doc?.rev ?? 0;

        // Lock-version recheck under the target lock: a newer commit (often
        // from another tab) means the base version is stale -> conflict.
        if (req.kind === 'write' && req.baseRev != null && req.baseRev !== currentRev) {
          await this.raiseConflict(req, doc, currentRev);
          return;
        }

        const attempt = (req.attempts || 0) + 1;
        await this.updateRequest(id, { status: Status.EXECUTING, attempts: attempt });

        let env;
        try {
          env = await this.transport.execute({
            opId: req.opId || req.id,
            requestId: req.requestId,
            requestVersion: req.requestVersion,
            target: req.target,
            kind: req.kind,
            priority: req.priority,
            content: req.content,
            baseVersion: currentRev,
            tabId: this.tabId,
          });
        } catch (err) {
          await this.scheduleRetry(id, attempt, {
            code: 'transport_error', message: String(err?.message || err), retryable: true,
          });
          return;
        }

        if (env?.kind === 'canceled' || env?.error?.code === 'canceled') {
          await this.updateRequest(id, { status: Status.CANCELED, lastError: env.error || { code: 'canceled' } });
          await this.log('request-canceled', `请求 ${id} 的本地服务操作已独立取消（opId=${req.opId}）`, { id });
          this.bus.emit({ type: 'request-changed', id });
          return;
        }

        if (env && env.ok === false) {
          const error = env.error || { code: 'unknown', message: '未知操作失败', retryable: false };
          if (error.retryable && attempt < this.maxAttempts) {
            await this.scheduleRetry(id, attempt, error);
          } else {
            await this.updateRequest(id, { status: Status.FAILED, lastError: error });
            await this.log('request-failed', `请求 ${id} 失败终止：${error.code} ${error.message}`, { id, error });
            this.bus.emit({ type: 'request-changed', id });
          }
          return;
        }

        if (req.kind === 'write') {
          await this.commitWrite(req, env, doc);
        } else {
          const receipt = this.summarize(env, currentRev);
          await this.updateRequest(id, { status: Status.DELIVERED, receipt });
          await this.log('read-delivered', `读取「${req.target}」返回结构化载荷（requestVersion=v${req.requestVersion}，served=v${receipt.servedVersion}）`, { id });
          this.bus.emit({ type: 'docs-changed', target: req.target });
        }
      });
    } catch (err) {
      if (err instanceof LockBusyError) {
        const current = await this.db.get('requests', id);
        if (current && ACTIVE_STATUSES.has(current.status)) {
          await this.updateRequest(id, { status: Status.QUEUED, ownerTab: null });
        }
        return;
      }
      console.warn('[engine] pipeline error', id, err);
      await this.scheduleRetry(id, (first.attempts || 0) + 1, { code: 'engine_error', message: String(err?.message || err), retryable: true });
    }
  }

  async scheduleRetry(id, attempt, error) {
    const delay = backoffDelay(attempt);
    const nextAttemptAt = this.clock() + delay;
    await this.updateRequest(id, {
      status: Status.RETRY_WAIT, attempts: attempt, lastError: error,
      nextAttemptAt,
    });
    await this.log(
      'retry-scheduled',
      `第 ${attempt} 次失败（${error.code}），${(delay / 1000).toFixed(1)}s 后重试；复用 requestId=${(await this.db.get('requests', id))?.requestId}，幂等账本保证不重复写入`,
      { id, attempt, delay, error },
    );
  }

  async raiseConflict(req, doc, currentRev) {
    const now = this.clock();
    const conflictId = uuid('cf');
    const conflict = {
      id: conflictId,
      target: req.target,
      status: 'pending',
      createdAt: now,
      baseRev: req.baseRev,
      currentRev,
      sourceRequestId: req.id,
      local: {
        content: req.content, updatedAt: req.createdAt, requestId: req.requestId,
        tabId: req.tabId, priority: req.priority, requestVersion: req.requestVersion,
      },
      remote: {
        content: doc?.content ?? '', rev: currentRev,
        updatedAt: doc?.updatedAt ?? now, writerTab: doc?.writerTab ?? 'unknown',
        requestVersion: doc?.requestVersion ?? null,
      },
    };
    await this.db.put('conflicts', conflictId, conflict);
    await this.updateRequest(req.id, { status: Status.CONFLICT, conflictId });
    await this.log(
      'conflict-detected',
      `「${req.target}」锁版本冲突：基线 v${req.baseRev} / 当前 v${currentRev}；双方版本与最后写入时间均已保留，等待用户选择合并`,
      { id: req.id, conflictId, target: req.target },
    );
    this.bus.emit({ type: 'conflict-created', conflictId });
  }

  // Atomic IndexedDB commit. The requestId ledger makes retries and duplicate
  // confirmations apply at most once.
  async commitWrite(req, env, _doc) {
    const now = this.clock();
    const receipt = this.summarize(env);
    await this.db.tx(['docs', 'versions', 'ledger', 'requests', 'conflicts'], 'readwrite', async (stores) => {
      const existingLedger = await stores.ledger.get(req.requestId);
      if (existingLedger) {
        const current = await stores.requests.get(req.id);
        await stores.requests.put(req.id, {
          ...(current || req), status: Status.DELIVERED, receipt: { ...receipt, duplicate: true, rev: existingLedger.rev },
          committedRev: existingLedger.rev, updatedAt: now,
        });
        return;
      }
      const doc = await stores.docs.get(req.target);
      const rev = (doc?.rev || 0) + 1;
      const docRecord = {
        target: req.target, content: req.content, rev,
        updatedAt: now, lastWriteAt: now, writerTab: this.tabId,
        requestVersion: req.requestVersion,
      };
      await stores.docs.put(req.target, docRecord);
      await stores.versions.put(`${req.target}@v${rev}`, {
        id: `${req.target}@v${rev}`, target: req.target, rev, content: req.content,
        updatedAt: now, writerTab: this.tabId, requestId: req.requestId,
        requestVersion: req.requestVersion, source: req.final ? 'final-confirm' : (req.mergeOf ? 'merge' : req.priority),
      });
      await stores.ledger.put(req.requestId, {
        requestId: req.requestId, at: now, target: req.target, rev,
        requestVersion: req.requestVersion,
      });
      const currentRequest = await stores.requests.get(req.id);
      await stores.requests.put(req.id, {
        ...(currentRequest || req), status: Status.DELIVERED, receipt: { ...receipt, rev },
        committedRev: rev, updatedAt: now,
      });
      if (req.mergeOf) {
        const conflict = await stores.conflicts.get(req.mergeOf);
        if (conflict && conflict.status === 'pending') {
          await stores.conflicts.put(req.mergeOf, {
            ...conflict, status: 'resolved',
            resolution: { decision: 'merged', content: req.content, resolvedAt: now, byTab: this.tabId, requestId: req.requestId, rev },
          });
          if (conflict.sourceRequestId) {
            const source = await stores.requests.get(conflict.sourceRequestId);
            if (source && source.status === Status.CONFLICT) {
              await stores.requests.put(conflict.sourceRequestId, {
                ...source, status: Status.DELIVERED, resolvedVia: req.id,
                committedRev: rev, updatedAt: now,
              });
            }
          }
        }
      }
    });
    await this.log(
      'write-committed',
      `写入提交「${req.target}」→ v${(await this.db.get('docs', req.target))?.rev}（requestId=${req.requestId}，幂等账本已记录）`,
      { id: req.id, target: req.target, requestId: req.requestId, mergeOf: req.mergeOf },
    );
    this.bus.emit({ type: 'docs-changed', target: req.target });
    this.bus.emit({ type: 'request-changed', id: req.id });
    if (req.mergeOf) this.bus.emit({ type: 'conflict-resolved', conflictId: req.mergeOf });
  }
}
