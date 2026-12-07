import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
	LayoutGuard,
	LayoutMode,
	LayoutConflictError,
	LayoutLoopError,
} from '../js/layout-guard.js';
import { LayoutCoordinator } from '../js/layout-coordinator.js';
import { FakeElement, FakeResizeObserver, createEnv } from './test-helper.js';

function buildContainer(doc, { width = 1000, height = 800, compactPanels = 1 } = {}) {
	const root = doc.createElement('div');
	root.setRect({ width, height });
	doc.body.appendChild(root);

	const scroller = doc.createElement('section');
	scroller.setAttribute('data-scrollable', '');
	root.appendChild(scroller);

	for (let index = 0; index < 5; index += 1) {
		const item = doc.createElement('article');
		item.setAttribute('data-item-id', `item-${index + 1}`);
		item.setAttribute('data-anchor-id', `item-${index + 1}`);
		scroller.appendChild(item);
	}

	for (let index = 0; index < compactPanels; index += 1) {
		const panel = doc.createElement('aside');
		panel.setAttribute('data-hide-in-compact', '');
		const button = doc.createElement('button');
		button.setAttribute('data-focus-id', `panel-button-${index}`);
		button.id = `panel-button-${index}`;
		panel.appendChild(button);
		root.appendChild(panel);
	}

	const fallback = doc.createElement('input');
	fallback.setAttribute('data-focus-fallback', '');
	fallback.id = 'fallback';
	root.appendChild(fallback);

	return { root, scroller, fallback };
}

function createGuard(doc, win, root, options = {}) {
	return new LayoutGuard(root, {
		env: win,
		document: doc,
		ResizeObserver: FakeResizeObserver,
		...options,
	});
}

beforeEach(() => {
	FakeResizeObserver.reset();
});

test('coalesces many resize deliveries into one frame and one pass', () => {
	const { win, doc } = createEnv();
	const { root } = buildContainer(doc);
	const guard = createGuard(doc, win, root);
	const layouts = [];
	guard.on('layout', (event) => layouts.push(event));

	const observer = FakeResizeObserver.instances[0];
	for (let index = 0; index < 20; index += 1) {
		observer.deliver(root, 900 - index, 700 + index);
	}
	assert.equal(win.queueLength(), 1, 'only one animation frame should be scheduled');

	win.flushFrames();
	assert.equal(layouts.length, 1);
	assert.equal(layouts[0].width, 881);
	assert.equal(layouts[0].height, 719);
	assert.equal(layouts[0].inputs, 20);
	guard.destroy();
});

test('switches to compact mode in extreme sizes and back to full', () => {
	const { win, doc } = createEnv();
	const { root } = buildContainer(doc);
	const guard = createGuard(doc, win, root);
	const observer = FakeResizeObserver.instances[0];

	observer.deliver(root, 300, 800);
	win.flushFrames();
	assert.equal(root.dataset.layoutMode, LayoutMode.COMPACT);
	assert.equal(root.classList.contains('is-compact'), true);
	const panel = root.querySelector('[data-hide-in-compact]');
	assert.equal(panel.hasAttribute('hidden'), true);
	assert.equal(panel.hasAttribute('inert'), true);
	assert.equal(panel.getAttribute('aria-hidden'), 'true');

	observer.deliver(root, 301, 800);
	win.flushFrames();
	assert.equal(root.dataset.layoutMode, LayoutMode.COMPACT,
		'width still below min width stays compact');

	observer.deliver(root, 700, 500);
	win.flushFrames();
	assert.equal(root.dataset.layoutMode, LayoutMode.FULL);
	assert.equal(panel.hasAttribute('hidden'), false);
	assert.equal(panel.hasAttribute('inert'), false);
	guard.destroy();
});

test('identical signatures are no-ops and never cause an infinite loop', () => {
	const { win, doc } = createEnv();
	const { root } = buildContainer(doc);
	const noops = [];
	const guard = createGuard(doc, win, root);
	guard.on('noop', (event) => noops.push(event));
	const observer = FakeResizeObserver.instances[0];

	observer.deliver(root, 640, 480);
	win.flushFrames();

	let loopError = null;
	guard.on('loop', (event) => { loopError = event.error; });
	for (let index = 0; index < 6; index += 1) {
		observer.deliver(root, 640, 480);
		win.flushFrames();
	}
	assert.ok(noops.length >= 4 && noops.length <= 6);
	assert.ok(loopError instanceof LayoutLoopError);

	// A genuinely new size unlocks the guard and recomputes the layout.
	observer.deliver(root, 800, 600);
	win.flushFrames();
	assert.equal(root.dataset.layoutMode, LayoutMode.FULL);
	assert.equal(guard.lastLayout.width, 800);
	guard.destroy();
});

test('preserves scroll anchor, focus and selection across relayouts', () => {
	const { win, doc } = createEnv();
	const { root, scroller } = buildContainer(doc);
	scroller.scrollTop = 300;
	const selected = root.querySelector('[data-item-id="item-3"]');
	selected.setAttribute('aria-selected', 'true');
	const focused = root.querySelector('[data-item-id="item-2"]');
	focused.focus();

	const guard = createGuard(doc, win, root);
	const observer = FakeResizeObserver.instances[0];

	const anchor = root.querySelector('[data-item-id="item-3"]');
	scroller.setRect({ width: 600, height: 400 });
	anchor.setRect({ top: 100, left: 0, width: 200, height: 40 });

	// During the layout pass the content shifts downward by 60px; the guard
	// must compensate scrollTop so the anchored item stays visually put.
	guard.options.onLayout = () => anchor.setRect({ top: 160, left: 0, width: 200, height: 40 });

	observer.deliver(root, 600, 400);
	win.flushFrames();

	assert.equal(scroller.scrollTop, 360, 'scroll anchored to the same item');
	assert.equal(selected.getAttribute('aria-selected'), 'true');
	assert.equal(doc.activeElement, focused);
	assert.equal(focused._focusOptions.preventScroll, true);
	guard.destroy();
});

test('keyboard focus cannot land on a hidden panel', () => {
	const { win, doc } = createEnv();
	const { root } = buildContainer(doc);
	const guard = createGuard(doc, win, root);
	const observer = FakeResizeObserver.instances[0];
	const button = root.querySelector('#panel-button-0');
	button.focus();

	observer.deliver(root, 200, 200);
	win.flushFrames();
	assert.equal(root.dataset.layoutMode, LayoutMode.COMPACT);
	assert.notEqual(doc.activeElement, button,
		'focus must be moved out before the panel becomes inert');

	// A late focusin event targeting the hidden panel is redirected.
	button.focus();
	doc.dispatch('focusin', { target: button });
	assert.notEqual(doc.activeElement, button);
	guard.destroy();
});

test('late observer callbacks and frames are invalid after destroy', () => {
	const { win, doc } = createEnv();
	const { root } = buildContainer(doc);
	const guard = createGuard(doc, win, root);
	const observer = FakeResizeObserver.instances[0];
	const layouts = [];
	guard.on('layout', (event) => layouts.push(event));

	observer.deliver(root, 500, 500);
	guard.destroy();
	win.flushFrames();
	assert.equal(layouts.length, 0);
	assert.equal(observer.disconnected, true);

	const guard2 = createGuard(doc, win, root);
	guard2.onResize([{ target: root, contentRect: { width: 500, height: 500 } }]);
	win.flushFrames();
	const signatureBeforeDestroy = guard2.appliedSignature;
	guard2.destroy();
	// Late deliveries and frames after teardown must not change any state.
	guard2.onResize([{ target: root, contentRect: { width: 1, height: 1 } }]);
	win.flushFrames();
	assert.equal(guard2.appliedSignature, signatureBeforeDestroy);
	assert.equal(guard2.pending, null);
	assert.throws(() => guard2.requestLayout({ mode: LayoutMode.FULL }), LayoutConflictError);
	guard2.destroy();
});

test('contradictory explicit inputs in one frame throw instead of merging', () => {
	const { win, doc } = createEnv();
	const { root } = buildContainer(doc);
	const guard = createGuard(doc, win, root);

	guard.requestLayout({ source: 'api', mode: LayoutMode.FULL });
	assert.throws(
		() => guard.requestLayout({ source: 'api', mode: LayoutMode.COMPACT }),
		(error) => error instanceof LayoutConflictError &&
			error.details.second.mode === LayoutMode.COMPACT,
	);
	win.flushFrames();
	guard.destroy();
});

test('explicit request contradicting measured size surfaces a conflict', () => {
	const { win, doc } = createEnv();
	const { root } = buildContainer(doc);
	const guard = createGuard(doc, win, root);
	let emitted = null;
	guard.on('conflict', (event) => { emitted = event.error; });

	guard.requestLayout({ source: 'api', width: 9999, height: 9999 });
	assert.throws(() => win.flushFrames(), LayoutConflictError);
	assert.ok(emitted instanceof LayoutConflictError);
	guard.destroy();
});

test('external DOM mutation is recomputed and flagged, never silently merged', () => {
	const { win, doc } = createEnv();
	const { root } = buildContainer(doc);
	const mutations = [];
	let mutateOnce = true;
	const guard = createGuard(doc, win, root, {
		onLayout: () => {
			if (mutateOnce) {
				guard.notifyMutation();
				mutateOnce = false;
			}
		},
	});
	guard.on('layout', (event) => mutations.push(event.externalMutation));
	const observer = FakeResizeObserver.instances[0];
	observer.deliver(root, 400, 400);
	win.flushFrames();
	assert.equal(mutations[0], true, 'first pass reports the concurrent mutation');

	observer.deliver(root, 401, 400);
	win.flushFrames();
	assert.equal(mutations.at(-1), false, 'a clean pass reports no mutation');
	guard.destroy();
});

test('coordinator batches multiple containers into a single frame', () => {
	const { win, doc } = createEnv();
	const first = buildContainer(doc);
	const second = buildContainer(doc);
	const coordinator = new LayoutCoordinator(win);
	const frames = [];
	coordinator.on('frame', (event) => frames.push(event));

	const guardA = coordinator.observe(first.root, { ResizeObserver: FakeResizeObserver });
	const guardB = coordinator.observe(second.root, { ResizeObserver: FakeResizeObserver });
	const obsA = FakeResizeObserver.instances[0];
	const obsB = FakeResizeObserver.instances[1];

	for (let index = 0; index < 8; index += 1) {
		obsA.deliver(first.root, 800 - index, 600);
		obsB.deliver(second.root, 700, 500 + index);
	}
	win.flushFrames();

	assert.equal(frames.length, 1);
	assert.equal(frames[0].count, 2);
	assert.equal(guardA.lastLayout.width, 793);
	assert.equal(guardB.lastLayout.height, 507);
	coordinator.destroy();
});
