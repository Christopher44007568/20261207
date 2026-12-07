import { CAPABILITY_BY_ID, CAPABILITIES, STATUS } from "./definitions.js";

const statuses = new Set(Object.values(STATUS));

function randomID(prefix, cryptoRef) {
  if (cryptoRef?.randomUUID) {
    return `${prefix}_${cryptoRef.randomUUID()}`;
  }
  const values = new Uint32Array(2);
  if (cryptoRef?.getRandomValues) {
    cryptoRef.getRandomValues(values);
  } else {
    values[0] = Math.floor(Math.random() * 0xffffffff);
    values[1] = Date.now();
  }
  return `${prefix}_${values[0].toString(16)}${values[1].toString(16)}`;
}

export function createPageIdentity({
  locationRef = globalThis.location,
  cryptoRef = globalThis.crypto,
} = {}) {
  const href = locationRef?.href ?? "http://localhost/";
  const pageKey = `${locationRef?.origin ?? ""}${locationRef?.pathname ?? "/"}`;
  return Object.freeze({
    id: randomID("page", cryptoRef),
    pageKey,
    href,
    createdAt: Date.now(),
  });
}

export class GuidePreferences {
  constructor(storage, pageKey, storageKey = "capability-guide.dismissed.v1") {
    this.storage = storage;
    this.key = `${storageKey}:${pageKey}`;
  }

  isDismissed() {
    try {
      return this.storage?.getItem(this.key) === "1";
    } catch {
      return false;
    }
  }

  dismiss() {
    try {
      this.storage?.setItem(this.key, "1");
    } catch {
      // A blocked storage still allows the current-session close behavior.
    }
  }
}

export class CapabilityStore {
  #items = new Map();
  #listeners = new Set();

  constructor(capabilities = CAPABILITIES) {
    for (const capability of capabilities) {
      this.#items.set(capability.id, {
        capabilityId: capability.id,
        status: STATUS.PENDING,
        reason: "正在检测当前能力",
        source: "initialize",
        revision: 0,
        changedAt: Date.now(),
      });
    }
  }

  get(capabilityId) {
    const item = this.#items.get(capabilityId);
    return item ? Object.freeze({ ...item }) : undefined;
  }

  snapshot() {
    return Object.freeze(
      [...this.#items.values()].map((item) => Object.freeze({ ...item })),
    );
  }

  setStatus(capabilityId, status, { reason = "", source = "update" } = {}) {
    if (!this.#items.has(capabilityId)) {
      throw new Error(`Unknown capability: ${capabilityId}`);
    }
    if (!statuses.has(status)) {
      throw new Error(`Unknown status: ${status}`);
    }
    const current = this.#items.get(capabilityId);
    if (current.status === status && current.reason === reason) {
      return false;
    }
    const next = Object.freeze({
      ...current,
      status,
      reason,
      source,
      revision: current.revision + 1,
      changedAt: Date.now(),
    });
    this.#items.set(capabilityId, next);
    this.#emit({ type: "capability", capabilityId, item: next });
    return true;
  }

  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(event) {
    for (const listener of this.#listeners) {
      listener(event);
    }
  }
}

export class TransactionScope {
  #disposers = new Set();

  constructor({ pageId, name = "permission-transaction" }) {
    this.id = randomID("txn", globalThis.crypto);
    this.pageId = pageId;
    this.name = name;
    this.reason = null;
    this.disposed = false;
    this.abortController = new AbortController();
  }

  get signal() {
    return this.abortController.signal;
  }

  get listenerCount() {
    return this.#disposers.size;
  }

  track(disposer) {
    if (typeof disposer !== "function") {
      throw new TypeError("transaction disposer must be a function");
    }
    if (this.disposed) {
      disposer();
      return () => {};
    }
    this.#disposers.add(disposer);
    return () => {
      if (!this.#disposers.delete(disposer)) return;
      disposer();
    };
  }

  isCurrent(pageId) {
    return !this.disposed && this.pageId === pageId;
  }

  dispose(reason = "completed") {
    if (this.disposed) return false;
    this.disposed = true;
    this.reason = reason;
    this.abortController.abort(reason);
    for (const disposer of [...this.#disposers].reverse()) {
      try {
        disposer();
      } catch (error) {
        console.error("Failed to dispose permission listener", error);
      }
    }
    this.#disposers.clear();
    return true;
  }
}

export class PermissionTimeoutError extends Error {
  constructor(capabilityId, diagnostic = {}) {
    super(`${capabilityId} permission request timed out`);
    this.name = "PermissionTimeoutError";
    this.code = "timeout";
    this.capabilityId = capabilityId;
    this.diagnostic = diagnostic;
  }
}

export class PageIdentityError extends Error {
  constructor(expectedPageId) {
    super("Permission result belongs to a stale page identity");
    this.name = "PageIdentityError";
    this.code = "page_identity_changed";
    this.expectedPageId = expectedPageId;
  }
}
