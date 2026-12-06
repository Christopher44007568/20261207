// DOM glue: chapter rendering, fake/real element measurement and input events.

import { INPUT_TYPES } from './telemetry.js';

export function createChapterElement(chapter, documentRef = document) {
	const element = documentRef.createElement('section');
	element.className = 'chapter';
	element.dataset.id = chapter.id;
	element.style.width = `${chapter.width}px`;
	element.style.height = `${chapter.height}px`;
	element.style.order = String(chapter.index);
	element.innerHTML = `
		<span class="chapter-badge">${chapter.index + 1}</span>
		<h2>${chapter.title || chapter.id}</h2>
		<p>offset ${chapter.offsetX} · width ${chapter.width}</p>
	`;
	return element;
}

export function renderChapters(container, chapters, documentRef = document) {
	container.innerHTML = '';
	for (const chapter of chapters) {
		chapter.element = createChapterElement(chapter, documentRef);
		container.appendChild(chapter.element);
	}
	return chapters;
}

// bindInputEvents attaches keyboard/wheel/touch handling and tags events with
// the telemetry input channel before the engine settles them.
export function bindInputEvents(container, engine, { ResizeObserverRef } = {}) {
	const cleanups = [];

	const onKeydown = (event) => {
		const map = {
			ArrowRight: 1, ArrowLeft: -1,
			PageDown: 1, PageUp: -1,
		};
		const direction = map[event.key];
		if (!direction) return;
		event.preventDefault();
		engine.notifyUserInput(INPUT_TYPES.KEYBOARD, event);
		engine.keyboardStep(direction);
	};

	const onWheel = (event) => {
		engine.notifyUserInput(INPUT_TYPES.WHEEL, event);
	};

	const onTouchStart = (event) => {
		engine.notifyUserInput(INPUT_TYPES.TOUCH, event);
	};

	const onScrollEnd = (event) => {
		// Browsers without a scrollend event rely on the engine settle timer;
		// scrollend additionally flags post-fling inertia for de-duplication.
		if (engine.lastUserInput === INPUT_TYPES.TOUCH && eventSourceIsTouch(container)) {
			engine.notifyInertia(event);
		}
	};

	container.addEventListener('keydown', onKeydown);
	container.addEventListener('wheel', onWheel, { passive: true });
	container.addEventListener('touchstart', onTouchStart, { passive: true });
	container.addEventListener('scrollend', onScrollEnd);
	cleanups.push(() => {
		container.removeEventListener('keydown', onKeydown);
		container.removeEventListener('wheel', onWheel);
		container.removeEventListener('touchstart', onTouchStart);
		container.removeEventListener('scrollend', onScrollEnd);
	});

	if (ResizeObserverRef) {
		const observer = new ResizeObserverRef(() => {
			engine.recompute({ reason: 'resize' });
		});
		observer.observe(container);
		cleanups.push(() => observer.disconnect());
	}

	return () => cleanups.forEach((cleanup) => cleanup());
}

function eventSourceIsTouch() {
	return typeof matchMedia === 'function'
		&& matchMedia('(pointer: coarse)').matches;
}

// applySnapCss writes the editor settings onto the scroll container.
export function applySnapCss(container, options, enabled) {
	container.style.scrollSnapType = enabled
		? `x ${options.strictness || 'proximity'}`
		: 'none';
	container.style.scrollPaddingLeft = `${options.scrollPadding}px`;
	for (const element of container.querySelectorAll('.chapter')) {
		element.style.scrollSnapAlign = options.align;
		element.style.scrollMarginLeft = `${options.scrollMargin}px`;
	}
}
