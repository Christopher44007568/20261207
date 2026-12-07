// Draft persistence with an in-memory fallback. The same store backs both
// modes so a mode switch never loses in-flight user input.

export class DraftStore {
	constructor(storage) {
		this.storage = storage ?? safeStorage();
		this.memory = new Map();
	}

	save(key, draft) {
		const serialized = JSON.stringify({ draft, savedAt: Date.now() });
		this.memory.set(key, serialized);
		if (this.storage) {
			try {
				this.storage.setItem(key, serialized);
			} catch {
				// Quota or privacy mode: the memory copy remains authoritative.
			}
		}
	}

	load(key) {
		const serialized = this.read(key);
		if (!serialized) {
			return null;
		}
		try {
			return JSON.parse(serialized).draft ?? null;
		} catch {
			return null;
		}
	}

	clear(key) {
		this.memory.delete(key);
		if (this.storage) {
			try {
				this.storage.removeItem(key);
			} catch {
				// ignore
			}
		}
	}

	read(key) {
		if (this.storage) {
			try {
				const persisted = this.storage.getItem(key);
				if (persisted) {
					return persisted;
				}
			} catch {
				// fall through to memory
			}
		}
		return this.memory.get(key) ?? null;
	}
}

function safeStorage() {
	try {
		const probe = '__dsd_probe__';
		globalThis.localStorage.setItem(probe, '1');
		globalThis.localStorage.removeItem(probe);
		return globalThis.localStorage;
	} catch {
		return null;
	}
}
