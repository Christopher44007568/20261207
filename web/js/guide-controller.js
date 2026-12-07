import { CAPABILITIES, STATUS } from "./definitions.js";
import {
  PageIdentityError,
  PermissionTimeoutError,
  TransactionScope,
} from "./capability-store.js";

function operationSnapshot(operation) {
  return Object.freeze({
    id: operation.id,
    capabilityId: operation.capabilityId,
    pageId: operation.pageId,
    transactionId: operation.transactionId,
    startedAt: operation.startedAt,
    undoable: operation.undoable,
    timedOut: operation.timedOut,
    diagnostic: operation.diagnostic,
    previous: operation.previous,
  });
}

function isAbortError(error) {
  return error?.name === "AbortError" || error?.code === "aborted";
}

export class CapabilityGuideController {
  #operations = new Map();
  #scopes = new Map();
  #listeners = new Set();
  #active = true;
  #sequence = 0;

  constructor({ store, adapter, pageIdentity, now = Date.now }) {
    this.store = store;
    this.adapter = adapter;
    this.pageIdentity = pageIdentity;
    this.now = now;
  }

  get activeOperationCount() {
    return [...this.#operations.values()].filter((item) => item.undoable).length;
  }

  isCurrentPage(pageId) {
    return this.#active && pageId === this.pageIdentity.id;
  }

  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  operations() {
    return Object.freeze(
      [...this.#operations.values()].map((operation) =>
        operationSnapshot(operation),
      ),
    );
  }

  async refresh(capabilityIds = CAPABILITIES.map((item) => item.id)) {
    const results = await Promise.allSettled(
      capabilityIds.map(async (capabilityId) => {
        const detection = await this.adapter.detectCapability(capabilityId, {
          pageId: this.pageIdentity.id,
          pageIdentity: this.pageIdentity,
        });
        return { capabilityId, detection };
      }),
    );
    for (const result of results) {
      if (result.status !== "fulfilled" || !this.#active) continue;
      const { capabilityId, detection } = result.value;
      if (!detection?.status) continue;
      this.store.setStatus(capabilityId, detection.status, {
        reason: detection.reason ?? "已更新当前能力",
        source: "detect",
      });
    }
    return this.store.snapshot();
  }

  async request(capabilityId) {
    if (!this.#active || !this.isCurrentPage(this.pageIdentity.id)) {
      throw new PageIdentityError(this.pageIdentity.id);
    }
    const item = this.store.get(capabilityId);
    if (!item) throw new Error(`Unknown capability: ${capabilityId}`);
    if (item.status === STATUS.AVAILABLE) {
      return { ok: false, code: "already_available", operation: null };
    }
    if (item.status === STATUS.DENIED) {
      return { ok: false, code: "denied_use_alternative", operation: null };
    }
    const existing = this.#operations.get(capabilityId);
    if (existing) {
      return { ok: true, code: "already_pending", operation: operationSnapshot(existing) };
    }

    const operation = {
      id: `op_${++this.#sequence}_${this.now()}`,
      capabilityId,
      pageId: this.pageIdentity.id,
      previous: { status: item.status, reason: item.reason },
      startedAt: this.now(),
      undoable: true,
      timedOut: false,
      diagnostic: null,
      transactionId: null,
    };
    const scope = new TransactionScope({
      pageId: operation.pageId,
      name: `permission:${capabilityId}`,
    });
    operation.transactionId = scope.id;
    this.#operations.set(capabilityId, operation);
    this.#scopes.set(operation.id, scope);
    this.store.setStatus(capabilityId, STATUS.PENDING, {
      reason: "等待浏览器确认",
      source: "request",
    });
    this.#emit({ type: "operation:started", operation: operationSnapshot(operation) });

    try {
      const result = await this.adapter.requestCapability(capabilityId, {
        signal: scope.signal,
        pageId: operation.pageId,
        pageIdentity: this.pageIdentity,
        requestId: operation.id,
        isCurrent: () => scope.isCurrent(this.pageIdentity.id),
      });
      if (!this.#ownsOperation(operation, scope)) return { ok: false, code: "stale" };
      if (result?.timedOut || result?.status === STATUS.PENDING) {
        this.#markTimedOut(operation, result?.diagnostic ?? result?.diagnosticBranches);
        return { ok: false, code: "timeout", operation: operationSnapshot(operation) };
      }
      const status = result?.status;
      if (status !== STATUS.AVAILABLE && status !== STATUS.DENIED) {
        throw new Error(`Adapter returned invalid status: ${status}`);
      }
      this.#resolveOperation(operation, status, result.reason, result.payload);
      return { ok: true, code: "resolved", operation: operationSnapshot(operation) };
    } catch (error) {
      if (!this.#ownsOperation(operation, scope)) {
        return { ok: false, code: "stale" };
      }
      if (error instanceof PermissionTimeoutError || error?.code === "timeout") {
        this.#markTimedOut(operation, error.diagnostic);
        return { ok: false, code: "timeout", operation: operationSnapshot(operation) };
      }
      if (error instanceof PageIdentityError || error?.code === "page_identity_changed") {
        this.#discardOperation(operation, "页面身份已变化，丢弃旧结果");
        return { ok: false, code: "stale" };
      }
      if (isAbortError(error)) {
        return { ok: false, code: "aborted" };
      }
      this.#resolveOperation(
        operation,
        STATUS.DENIED,
        error?.message || "申请失败，请使用替代入口",
      );
      return { ok: false, code: "failed", operation: operationSnapshot(operation) };
    } finally {
      if (this.#scopes.has(operation.id)) {
        scope.dispose("settled");
        this.#scopes.delete(operation.id);
      }
    }
  }

  undo(operationId) {
    const operation = [...this.#operations.values()].find(
      (candidate) => candidate.id === operationId,
    );
    if (!operation || !operation.undoable || !this.#active) {
      return { ok: false, code: "not_undoable" };
    }
    operation.undoable = false;
    this.#operations.delete(operation.capabilityId);
    const scope = this.#scopes.get(operation.id);
    scope?.dispose("undone");
    this.#scopes.delete(operation.id);
    this.store.setStatus(operation.capabilityId, operation.previous.status, {
      reason: "申请已撤销，已恢复原状态",
      source: "undo",
    });
    Promise.resolve(
      this.adapter.cancelCapability?.(operation.capabilityId, {
        pageId: operation.pageId,
        requestId: operation.id,
      }),
    ).catch((error) => console.warn("Adapter cancel failed", error));
    const snapshot = operationSnapshot(operation);
    this.#emit({ type: "operation:undone", operation: snapshot });
    return { ok: true, operation: snapshot };
  }

  dispose(reason = "page_closed") {
    if (!this.#active) return;
    this.#active = false;
    for (const scope of this.#scopes.values()) {
      scope.dispose(reason);
    }
    this.#scopes.clear();
    this.#operations.clear();
    this.#emit({ type: "controller:disposed", reason });
    this.#listeners.clear();
  }

  #ownsOperation(operation, scope) {
    return (
      this.#active &&
      this.#operations.get(operation.capabilityId) === operation &&
      !scope.disposed &&
      scope.isCurrent(this.pageIdentity.id)
    );
  }

  #markTimedOut(operation, diagnostic) {
    operation.timedOut = true;
    operation.undoable = true;
    operation.diagnostic = diagnostic ?? [];
    this.store.setStatus(operation.capabilityId, STATUS.PENDING, {
      reason: "等待确认超时，申请仍可撤销",
      source: "timeout",
    });
    this.#emit({ type: "operation:timeout", operation: operationSnapshot(operation) });
  }

  #resolveOperation(operation, status, reason, payload) {
    operation.undoable = false;
    this.#operations.delete(operation.capabilityId);
    this.store.setStatus(operation.capabilityId, status, {
      reason: reason || (status === STATUS.AVAILABLE ? "浏览器已确认授权" : "浏览器已拒绝"),
      source: "request",
    });
    this.#emit({
      type: "operation:confirmed",
      operation: operationSnapshot(operation),
      status,
      payload,
    });
  }

  #discardOperation(operation, reason) {
    operation.undoable = false;
    this.#operations.delete(operation.capabilityId);
    this.store.setStatus(operation.capabilityId, operation.previous.status, {
      reason,
      source: "stale",
    });
    this.#emit({ type: "operation:discarded", operation: operationSnapshot(operation), reason });
  }

  #emit(event) {
    for (const listener of this.#listeners) {
      listener(event);
    }
  }
}
