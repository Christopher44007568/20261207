import test from 'node:test';
import assert from 'node:assert/strict';

import { DraftStore } from '../../web/js/draft-store.js';

test('draft round trips through the provided storage', () => {
	const map = new Map();
	const storage = {
		getItem: (key) => map.get(key) ?? null,
		setItem: (key, value) => map.set(key, value),
		removeItem: (key) => map.delete(key),
	};
	const store = new DraftStore(storage);
	store.save('k1', { draft: 'hello', choice: 'A' });

	assert.deepEqual(store.load('k1'), { draft: 'hello', choice: 'A' });
	store.clear('k1');
	assert.equal(store.load('k1'), null);
});

test('memory fallback keeps drafts when storage throws', () => {
	const failingStorage = {
		getItem() {
			throw new Error('blocked');
		},
		setItem() {
			throw new Error('blocked');
		},
		removeItem() {
			throw new Error('blocked');
		},
	};
	const store = new DraftStore(failingStorage);
	store.save('k2', { draft: 'retained' });
	assert.deepEqual(store.load('k2'), { draft: 'retained' });
});

test('corrupt persisted data degrades to null instead of throwing', () => {
	const storage = {
		getItem: () => '{not-json',
		setItem() {},
		removeItem() {},
	};
	const store = new DraftStore(storage);
	assert.equal(store.load('k3'), null);
});
