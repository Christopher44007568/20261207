import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fetchBoundaries, normalizeBoundaries } from '../internal/server/web/js/api.js';

test('normalizeBoundaries handles legacy v1 border boxes', () => {
	const normalized = normalizeBoundaries({
		schema: 'snap-boundaries/v1',
		version: 'v1',
		boundaries: [{
			chapter_id: 'ch-01',
			index: 0,
			start_x: 0,
			end_x: 320,
			top: 0,
			bottom: 220,
		}],
	});
	assert.equal(normalized.version, 'v1');
	assert.equal(normalized.serverTargets, null);
	assert.equal(normalized.chapters[0].width, 320);
	assert.equal(normalized.chapters[0].height, 220);
});

test('normalizeBoundaries keeps v2 targets and snap metrics', () => {
	const normalized = normalizeBoundaries({
		schema: 'snap-boundaries/v2',
		version: 'v2',
		scrollPadding: 24,
		scrollMargin: 8,
		chapters: [{ id: 'ch-01', index: 0, offsetX: 0, width: 320, height: 220 }],
		targets: [{ chapterId: 'ch-01', index: 0, x: 0, left: 0, right: 320, height: 220 }],
	});
	assert.equal(normalized.serverTargets.length, 1);
	assert.equal(normalized.scrollPadding, 24);
});

test('fetchBoundaries sends query parameters and parses JSON', async () => {
	const fakeFetch = async (url) => {
		assert.match(url, /version=v2/);
		assert.match(url, /count=4/);
		return {
			ok: true,
			json: async () => ({ version: 'v2', schema: 'snap-boundaries/v2', chapters: [], targets: [] }),
		};
	};
	const payload = await fetchBoundaries({ version: 'v2', count: 4 }, fakeFetch);
	assert.equal(payload.version, 'v2');
});

test('fetchBoundaries surfaces stub error messages', async () => {
	const fakeFetch = async () => ({
		ok: false,
		json: async () => ({ error: 'unsupported schema version "v9"' }),
	});
	await assert.rejects(
		() => fetchBoundaries({ version: 'v9' }, fakeFetch),
		/unsupported schema version/,
	);
});
