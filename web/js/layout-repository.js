import { normalizeLayout, profileKey } from './layout-core.js';

const STORAGE_PREFIX = 'multi-panel-workspace.v1';

export class MemoryStorage {
  constructor(seed = {}) {
    this.values = new Map(Object.entries(seed));
  }
  getItem(key) {
    return this.values.has(key) ? this.values.get(key) : null;
  }
  setItem(key, value) {
    this.values.set(key, String(value));
  }
  removeItem(key) {
    this.values.delete(key);
  }
  clear() {
    this.values.clear();
  }
}

export class LayoutRepository {
  constructor(storage, prefix = STORAGE_PREFIX) {
    if (!storage) throw new TypeError('storage is required');
    this.storage = storage;
    this.prefix = prefix;
  }

  storageKey(scope) {
    return `${this.prefix}:${profileKey(scope)}`;
  }

  load(scope, filter = 'all') {
    const key = this.storageKey(scope);
    const raw = this.storage.getItem(key);
    if (!raw) return { layout: normalizeLayout(null, filter), saved: false };
    try {
      return { layout: normalizeLayout(JSON.parse(raw), filter), saved: true };
    } catch {
      return { layout: normalizeLayout(null, filter), saved: false, corrupt: true };
    }
  }

  // Only the current scope's key is written. A resize while compact can never
  // mutate the profile remembered for medium or wide.
  save(scope, layout) {
    const key = this.storageKey(scope);
    const clean = normalizeLayout(layout);
    const serialized = JSON.stringify(clean);
    this.storage.setItem(key, serialized);
    return clean;
  }

  remove(scope) {
    this.storage.removeItem(this.storageKey(scope));
  }

  keysForDevice(device) {
    const prefix = `${this.prefix}:${device}/`;
    const keys = [];
    if (typeof this.storage.length === 'number' && typeof this.storage.key === 'function') {
      for (let i = 0; i < this.storage.length; i += 1) {
        const key = this.storage.key(i);
        if (key?.startsWith(prefix)) keys.push(key);
      }
      return keys;
    }
    if (this.storage.values instanceof Map) {
      for (const key of this.storage.values.keys()) {
        if (key.startsWith(prefix)) keys.push(key);
      }
    }
    return keys;
  }
}

export function browserStorage() {
  try {
    const probe = '__workspace_probe__';
    localStorage.setItem(probe, probe);
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    return new MemoryStorage();
  }
}
