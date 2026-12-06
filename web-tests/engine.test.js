import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SnapEngine } from '../internal/server/web/js/engine.js';
import { ORIGINS, INPUT_TYPES } from '../internal/server/web/js/telemetry.js';
import {
	createManualTimers,
	layoutChapters,
	makeChapters,
	makeEngineDeps,
} from './helpers/fake-dom.js';

function createEngine({ count = 6, options = {}, clientWidth = 800 } = {}) {
	const { container, timers } = makeEngineDeps({ clientWidth });
	const chapters = makeChapters(count);
	const engine = new SnapEngine({ container, chapters, options, timers });
	timers.flush();
	return { engine, container, chapters, timers };
}

test('builds snap targets from element boundaries and marks first target current', () => {
	const { engine } = createEngine();
	assert.equal(engine.targets.length, 6);
	assert.equal(engine.targets[0].x, 0);
	const { current, next } = engine.getMarkers();
	assert.equal(current.id, 'ch-01');
	assert.equal(next.id, 'ch-02');
	assert.ok(engine.chapters[0].element.classList.contains('snap-current'));
	assert.ok(engine.chapters[1].element.classList.contains('snap-next'));
});

test('content size change recomputes from actual boundaries and bumps revision', () => {
	const { engine, chapters } = createEngine();
	const revisionBefore = engine.boundaryRevision;
	const oldX = engine.targets[2].x;
	chapters[2].element.offsetLeft += 120;
	chapters[2].element.offsetHeight = 99;
	engine.recompute({ reason: 'resize' });
	assert.equal(engine.targets[2].x, oldX + 120);
	assert.equal(engine.targets[2].height, 99);
	assert.ok(engine.boundaryRevision > revisionBefore);
});

test('free resting position is reported as free, not a snap failure', () => {
	const { engine, container, timers } = createEngine();
	const settleEvents = [];
	engine.on('settle', (payload) => settleEvents.push(payload.status));
	container.scrollLeft = engine.targets[1].x + 40;
	container.dispatch({ type: 'scroll' });
	timers.flush();
	assert.deepEqual(settleEvents, ['free']);
	assert.equal(engine.telemetry.list().length, 0);
});

test('programmatic jump is logged separately from user gestures', () => {
	const { engine, timers } = createEngine();
	engine.scrollToTarget(engine.targets[2], { input: INPUT_TYPES.API });
	timers.flush();
	const events = engine.telemetry.list();
	assert.equal(events.length, 1);
	assert.equal(events[0].origin, ORIGINS.PROGRAMMATIC);
	assert.equal(events[0].input, INPUT_TYPES.API);
	assert.equal(events[0].toTarget, 'ch-03');
	assert.equal(engine.telemetry.eventsByOrigin(ORIGINS.GESTURE).length, 0);
});

test('keyboard jump keeps gesture origin with keyboard input tag', () => {
	const { engine, timers } = createEngine();
	engine.keyboardStep(1);
	timers.flush();
	const event = engine.telemetry.list().at(-1);
	assert.equal(event.origin, ORIGINS.GESTURE);
	assert.equal(event.input, INPUT_TYPES.KEYBOARD);
	assert.equal(event.toTarget, 'ch-02');
});

test('keyboard step range controls how many chapters each press crosses', () => {
	const { engine, timers } = createEngine({ options: { keyboardStep: 3 } });
	engine.keyboardStep(1);
	timers.flush();
	assert.equal(engine.telemetry.list().at(-1).toTarget, 'ch-04');
});

test('touch inertia on the same target never double counts', () => {
	const { engine, container, timers } = createEngine();
	engine.notifyUserInput(INPUT_TYPES.TOUCH, {});
	container.scrollLeft = engine.targets[1].x;
	container.dispatch({ type: 'scroll', __snapInput: INPUT_TYPES.TOUCH });
	timers.flush();
	assert.equal(engine.telemetry.list().length, 1);

	const inertiaEvent = { type: 'scroll', __snapInput: INPUT_TYPES.TOUCH };
	engine.notifyInertia(inertiaEvent);
	container.dispatch(inertiaEvent);
	timers.flush();
	assert.equal(engine.telemetry.list().length, 1);
});

test('deleting a chapter invalidates old points and undo restores order and scroll', () => {
	const { engine, container, timers } = createEngine();
	engine.scrollToTarget(engine.targets[2], { input: INPUT_TYPES.API });
	timers.flush();
	const scrollAtDelete = container.scrollLeft;
	assert.ok(scrollAtDelete > 0);

	engine.deleteChapter('ch-02');
	assert.equal(engine.targets.length, 5);
	assert.ok(!engine.targets.some((target) => target.id === 'ch-02'));

	container.scrollLeft = 0;
	container.dispatch({ type: 'scroll' });
	timers.flush();
	const restored = engine.undo();
	assert.equal(restored.reason, 'delete:ch-02');
	assert.equal(engine.targets.length, 6);
	assert.deepEqual(engine.chapters.map((chapter) => chapter.id).slice(0, 3),
		['ch-01', 'ch-02', 'ch-03']);
	assert.equal(container.scrollLeft, scrollAtDelete);
});

test('reordering chapters rebuilds targets and undo restores original order', () => {
	const { engine } = createEngine();
	const original = engine.chapters.map((chapter) => chapter.id);
	const reordered = [original[1], original[0], ...original.slice(2)];
	engine.reorderChapters(reordered);
	assert.deepEqual(engine.chapters.map((chapter) => chapter.id), reordered);
	assert.equal(engine.boundaryRevision, 2);
	engine.undo();
	assert.deepEqual(engine.chapters.map((chapter) => chapter.id), original);
	assert.deepEqual(
		engine.chapters.map((chapter) => chapter.element.order),
		[0, 1, 2, 3, 4, 5],
	);
});

test('disabled snap keeps settings, allows free scroll and logs nothing', () => {
	const { engine, container, timers } = createEngine();
	const settings = { ...engine.options };
	engine.disableSnap();
	assert.equal(container.snapStrictness, 'none');
	container.scrollLeft = 137;
	container.dispatch({ type: 'scroll' });
	timers.flush();
	assert.deepEqual(engine.telemetry.list(), []);
	assert.deepEqual(engine.options, settings);
	assert.equal(engine.history.size(), 0);
});

test('re-enabling resumes at nearest chapter without catch-up logging', () => {
	const { engine, container, timers } = createEngine();
	engine.disableSnap();
	container.scrollLeft = engine.targets[3].x + 5;
	container.dispatch({ type: 'scroll' });
	timers.flush();

	engine.enableSnap();
	timers.flush();
	const events = engine.telemetry.list();
	assert.equal(events.length, 1);
	assert.equal(events[0].input, INPUT_TYPES.RESUME);
	assert.equal(events[0].toTarget, 'ch-04');
	assert.equal(container.snapStrictness, 'proximity');
});

test('undo restores configuration edits together with scroll position', () => {
	const { engine } = createEngine({ options: { scrollPadding: 10 } });
	engine.updateOptions({ scrollPadding: 60 });
	assert.equal(engine.options.scrollPadding, 60);
	engine.undo();
	assert.equal(engine.options.scrollPadding, 10);
});

test('recompute after resize preserves current scroll position when possible', () => {
	const { engine, container, chapters } = createEngine();
	container.scrollLeft = 200;
	container.dispatch({ type: 'scroll' });
	layoutChapters(chapters, { width: 260, gap: 12 });
	engine.recompute({ reason: 'resize' });
	assert.equal(container.scrollLeft, 200);
});

test('destroy removes the scroll listener and pending timers', () => {
	const { engine, container, timers } = createEngine();
	container.scrollLeft = engine.targets[1].x;
	container.dispatch({ type: 'scroll' });
	assert.ok(timers.pendingCount() > 0);
	engine.destroy();
	assert.equal(timers.pendingCount(), 0);
});
