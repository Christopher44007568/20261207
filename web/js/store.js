// Storage port: the production implementation is IndexedDB (IDBStore).
// MemoryStore implements the same async interface so the arbitration engine
// can be exercised deterministically under `node --test`.

export const STORE_KEYPATH = {
  meta: 'key',
  docs: 'target',
  versions: 'id',
  requests: 'id',
  locks: 'target',
  identities: 'tabId',
  conflicts: 'id',
  ledger: 'requestId',
  readonly: 'id',
  journal: 'id',
};

export const STORE_NAMES = Object.keys(STORE_KEYPATH);

export class MemoryStore {
  constructor() {
    /** @type {Map<string, Map<string, any>>} */
    this.tables = new Map();
  }

  _table(store) {
    if (!this.tables.has(store)) this.tables.set(store, new Map());
    return this.tables.get(store);
  }

  async all(store) {
    return [...this._table(store).values()];
  }

  async get(store, key) {
    return this._table(store).get(key);
  }

  async put(store, key, value) {
    this._table(store).set(key, value);
    return value;
  }

  async del(store, key) {
    this._table(store).delete(key);
  }

  async tx(storeNames, _mode, fn) {
    const adapters = {};
    for (const name of storeNames) {
      const table = this._table(name);
      adapters[name] = {
        get: async (key) => table.get(key),
        put: async (key, value) => {
          table.set(key, value);
          return value;
        },
        del: async (key) => {
          table.delete(key);
        },
      };
    }
    return await fn(adapters);
  }

  async close() {}
}

export class IDBStore {
  constructor(db) {
    this.db = db;
  }

  static async open(name = 'local-arb-panel', version = 1) {
    if (typeof indexedDB === 'undefined') {
      throw new Error('IndexedDB is not available in this environment');
    }
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(name, version);
      req.onupgradeneeded = () => {
        const database = req.result;
        for (const [store, keyPath] of Object.entries(STORE_KEYPATH)) {
          if (!database.objectStoreNames.contains(store)) {
            database.createObjectStore(store, { keyPath });
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('IndexedDB open blocked by another tab'));
    });
    return new IDBStore(db);
  }

  _request(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async all(store) {
    const tx = this.db.transaction(store, 'readonly');
    return this._request(tx.objectStore(store).getAll());
  }

  async get(store, key) {
    const tx = this.db.transaction(store, 'readonly');
    return this._request(tx.objectStore(store).get(key));
  }

  async put(store, key, value) {
    const record = { ...value, [STORE_KEYPATH[store]]: key };
    const tx = this.db.transaction(store, 'readwrite');
    await this._request(tx.objectStore(store).put(record));
    await this._txDone(tx);
    return record;
  }

  async del(store, key) {
    const tx = this.db.transaction(store, 'readwrite');
    await this._request(tx.objectStore(store).delete(key));
    await this._txDone(tx);
  }

  // Atomic multi-store transaction. The callback receives store adapters
  // whose methods return promises; the transaction commits when the callback
  // resolves and all requests complete.
  async tx(storeNames, mode, fn) {
    const tx = this.db.transaction(storeNames, mode);
    const adapters = {};
    for (const name of storeNames) {
      const objectStore = tx.objectStore(name);
      adapters[name] = {
        get: (key) => this._request(objectStore.get(key)),
        put: (key, value) => {
          const record = { ...value, [STORE_KEYPATH[name]]: key };
          return this._request(objectStore.put(record));
        },
        del: (key) => this._request(objectStore.delete(key)),
      };
    }
    const result = await fn(adapters);
    await this._txDone(tx);
    return result;
  }

  _txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('transaction aborted'));
    });
  }

  async close() {
    this.db.close();
  }
}
