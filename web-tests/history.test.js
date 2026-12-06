import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createHistory, diffChapterOrder } from '../internal/server/web/js/history.js';

const baseState = () => ({
	options: { align: 'start', scrollPadding: 24, scrollMargin: 8, keyboardStep: 1 },
	chapterIds: ['a', 'b', 'c'],
	scrollLeft: 344,
	activeChapterId: 'b',
	snapEnabled: true,
});

test('push and pop restore full snapshots independently', () => {
	const history = createHistory();
	const first = baseState();
	history.push(first);
	first.chapterIds.push('d');
	first.scrollLeft = 900;
	const restored = history.pop();
	assert.deepEqual(restored.chapterIds, ['a', 'b', 'c']);
	assert.equal(restored.scrollLeft, 344);
	assert.equal(history.canUndo(), false);
});

test('history enforces its size limit', () => {
	const history = createHistory(2);
	history.push(baseState());
	history.push(baseState());
	history.push(baseState());
	assert.equal(history.size(), 2);
});

test('diffChapterOrder reports deletions and ordering changes', () => {
	assert.deepEqual(diffChapterOrder(['a', 'b', 'c'], ['a', 'c']), {
		deleted: ['b'],
		orderChanged: true,
});
	assert.deepEqual(diffChapterOrder(['a', 'b'], ['b', 'a']), {
		deleted: [],
		orderChanged: true,
	});
	assert.deepEqual(diffChapterOrder(['a', 'b'], ['a', 'b']), {
		deleted: [],
		orderChanged: false,
	});
});
