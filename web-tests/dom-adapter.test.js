import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SnapEngine } from '../internal/server/web/js/engine.js';
import {
	applySnapCss,
	bindInputEvents,
	createChapterElement,
	renderChapters,
} from '../internal/server/web/js/dom-adapter.js';
import {
	FakeContainer,
	FakeElement,
	createManualTimers,
	makeChapters,
} from './helpers/fake-dom.js';

const fakeDocument = {
	createElement(tagName) {
		return new FakeElement(tagName);
	},
};

test('createChapterElement reflects chapter metrics and dataset', () => {
	const element = createChapterElement(
		{ id: 'ch-01', index: 0, title: '第一章', offsetX: 0, width: 320, height: 220 },
		fakeDocument,
	);
	assert.equal(element.dataset.id, 'ch-01');
	assert.match(element.style.width, /320px/);
	assert.match(element.innerHTML, /第一章/);
});

test('renderChapters attaches an element to every chapter', () => {
	const container = new FakeContainer();
	const chapters = makeChapters(3);
	renderChapters(container, chapters, fakeDocument);
	assert.equal(container.children.length, 3);
	assert.ok(chapters.every((chapter) => chapter.element));
});

test('bindInputEvents turns arrow keys into keyboard-range jumps', () => {
	const container = new FakeContainer();
	const timers = createManualTimers();
	const chapters = makeChapters(4);
	const engine = new SnapEngine({ container, chapters, timers });
	const dispose = bindInputEvents(container, engine);

	container.dispatch({ type: 'keydown', key: 'ArrowRight', preventDefault() {} });
	timers.flush();
	assert.equal(engine.telemetry.list().at(-1).input, 'keyboard');

	container.dispatch({ type: 'keydown', key: 'ArrowLeft', preventDefault() {} });
	timers.flush();
	assert.equal(engine.telemetry.list().at(-1).toTarget, 'ch-01');
	dispose();
});

test('resize observer triggers boundary recomputation', () => {
	const container = new FakeContainer();
	const timers = createManualTimers();
	const chapters = makeChapters(3);
	const engine = new SnapEngine({ container, chapters, timers });
	const observed = [];
	class FakeResizeObserver {
		constructor(callback) {
			this.callback = callback;
		}
		observe(target) {
			observed.push(target);
		}
		disconnect() {
			this.disconnected = true;
		}
	}
	let observer;
	const dispose = bindInputEvents(container, engine, {
		ResizeObserverRef: class extends FakeResizeObserver {
			constructor(callback) {
				super(callback);
				observer = this;
			}
		},
	});
	assert.equal(observed[0], container);
	const revision = engine.boundaryRevision;
	chapters[0].element.offsetWidth = 500;
	observer.callback();
	assert.ok(engine.boundaryRevision > revision);
	assert.equal(engine.targets[0].width, 500);
	dispose();
	assert.equal(observer.disconnected, true);
});

test('applySnapCss writes container and chapter CSS settings', () => {
	const container = new FakeContainer();
	const chapters = makeChapters(2);
	renderChapters(container, chapters, fakeDocument);
	applySnapCss(container, {
		align: 'center',
		strictness: 'mandatory',
		scrollPadding: 30,
		scrollMargin: 12,
	}, true);
	assert.equal(container.style.scrollSnapType, 'x mandatory');
	assert.equal(container.style.scrollPaddingLeft, '30px');
	assert.equal(container.children[0].style.scrollSnapAlign, 'center');
	assert.equal(container.children[0].style.scrollMarginLeft, '12px');

	applySnapCss(container, { align: 'start', scrollPadding: 30, scrollMargin: 12 }, false);
	assert.equal(container.style.scrollSnapType, 'none');
});
