import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
	clampScroll,
	currentAndNext,
	nearestTarget,
	normalizeOptions,
	recomputeTargets,
	snapStatus,
	stepTarget,
	targetFromBox,
} from '../internal/server/web/js/geometry.js';

test('normalizeOptions applies defaults and rejects bad enums', () => {
	const options = normalizeOptions({ align: 'weird', scrollPadding: -5, keyboardStep: 0 });
	assert.equal(options.align, 'start');
	assert.equal(options.scrollPadding, 24);
	assert.equal(options.keyboardStep, 1);
	assert.equal(normalizeOptions({ align: 'center' }).align, 'center');
});

test('targetFromBox mirrors margin + padding snap geometry', () => {
	const options = normalizeOptions({ scrollPadding: 24, scrollMargin: 8 });
	const target = targetFromBox(
		{ id: 'a', offsetLeft: 100, offsetWidth: 320, offsetHeight: 220 },
		0,
		options,
	);
	assert.equal(target.x, 100 - 24 - 8);
	assert.equal(target.right, 420);
});

test('targetFromBox clamps negative start positions to zero', () => {
	const options = normalizeOptions({ scrollPadding: 24, scrollMargin: 8 });
	const target = targetFromBox({ id: 'a', offsetLeft: 10, offsetWidth: 100 }, 0, options);
	assert.equal(target.x, 0);
});

test('recomputeTargets uses actual element boundaries after resize', () => {
	const options = normalizeOptions({});
	const boxes = [
		{ id: 'a', offsetLeft: 0, offsetWidth: 100, offsetHeight: 200 },
		{ id: 'b', offsetLeft: 140, offsetWidth: 200, offsetHeight: 260 },
	];
	const before = recomputeTargets(boxes, 800, options);
	boxes[1].offsetLeft = 300;
	boxes[1].offsetHeight = 180;
	const after = recomputeTargets(boxes, 800, options);
	assert.notEqual(before[1].x, after[1].x);
	assert.equal(after[1].height, 180);
	assert.equal(after[1].x, 300 - options.scrollPadding - options.scrollMargin);
});

test('nearestTarget and currentAndNext label current and following target', () => {
	const targets = [
		{ id: 'a', index: 0, x: 0 },
		{ id: 'b', index: 1, x: 100 },
		{ id: 'c', index: 2, x: 200 },
	];
	assert.equal(nearestTarget(targets, 109).id, 'b');
	assert.equal(nearestTarget(targets, 1000).id, 'c');
	const labels = currentAndNext(targets, 49);
	assert.equal(labels.current.id, 'a');
	assert.equal(labels.next.id, 'b');
	assert.equal(currentAndNext(targets, 200).next, null);
});

test('snapStatus treats resting between points as free, never failed', () => {
	const targets = [{ id: 'a', index: 0, x: 0 }, { id: 'b', index: 1, x: 100 }];
	const options = normalizeOptions({ settleTolerance: 6 });
	assert.equal(snapStatus(targets, 50, options), 'free');
	assert.equal(snapStatus(targets, 101, options), 'on-snap');
	assert.equal(snapStatus([], 10, options), 'empty');
});

test('stepTarget clamps keyboard movement to target range', () => {
	const targets = [{ id: 'a', index: 0, x: 0 }, { id: 'b', index: 1, x: 100 }];
	assert.equal(stepTarget(targets, 0, -3).id, 'a');
	assert.equal(stepTarget(targets, 0, 1).id, 'b');
	assert.equal(stepTarget(targets, 1, 1).id, 'b');
});

test('clampScroll keeps values inside the scrollable range', () => {
	assert.equal(clampScroll(-5, 100), 0);
	assert.equal(clampScroll(120, 100), 100);
	assert.equal(clampScroll(40, 100), 40);
});
