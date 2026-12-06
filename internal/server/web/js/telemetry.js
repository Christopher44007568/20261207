// Telemetry records how the reader arrived at each snap point.
// Programmatic jumps and user gestures are always logged separately, and
// touch inertia that re-settles on the same target is counted only once.

export const ORIGINS = Object.freeze({
	PROGRAMMATIC: 'programmatic',
	GESTURE: 'gesture',
});

export const INPUT_TYPES = Object.freeze({
	KEYBOARD: 'keyboard',
	WHEEL: 'wheel',
	TOUCH: 'touch',
	DRAG: 'drag',
	API: 'api',
	INIT: 'init',
	RESUME: 'resume',
});

export function createTelemetry(now = () => Date.now()) {
	const events = [];
	// Tracks the last target counted per input type so inertia events that
	// merely re-settle on the same chapter cannot double count it.
	const lastCounted = new Map();

	function record(entry) {
		const event = {
			seq: events.length + 1,
			at: now(),
			origin: entry.origin,
			input: entry.input,
			fromTarget: entry.fromTarget ?? null,
			toTarget: entry.toTarget ?? null,
			scrollLeft: entry.scrollLeft ?? 0,
			inertia: Boolean(entry.inertia),
		};
		events.push(event);
		return event;
	}

	// recordSnap should be called once per settle. It returns the stored
	// event, or null when the snap is an inertia duplicate.
	function recordSnap({ input, origin, fromTarget, toTarget, scrollLeft, inertia }) {
		const key = input || 'unknown';
		const previous = lastCounted.get(key);
		if (inertia && previous && previous.toTarget === toTarget) {
			return null;
		}
		const event = record({
			input,
			origin,
			fromTarget,
			toTarget,
			scrollLeft,
			inertia,
		});
		lastCounted.set(key, { toTarget, at: event.at });
		return event;
	}

	// resetInput is called when a fresh user interaction begins, allowing
	// the same target to be counted again after an explicit re-entry.
	function resetInput(input) {
		lastCounted.delete(input);
	}

	function eventsByOrigin(origin) {
		return events.filter((event) => event.origin === origin);
	}

	function countByTarget(targetId) {
		return events.filter((event) => event.toTarget === targetId).length;
	}

	return {
		record,
		recordSnap,
		resetInput,
		eventsByOrigin,
		countByTarget,
		list: () => events.slice(),
		clear: () => {
			events.length = 0;
			lastCounted.clear();
		},
	};
}

// classifyInput maps a DOM event source to the telemetry input type.
export function classifyInput(event) {
	if (!event) return INPUT_TYPES.API;
	if (event.pointerType === 'touch' || event.type === 'touchstart') {
		return INPUT_TYPES.TOUCH;
	}
	if (event.type === 'keydown') return INPUT_TYPES.KEYBOARD;
	if (event.type === 'wheel') return INPUT_TYPES.WHEEL;
	if (event.pointerType === 'mouse') return INPUT_TYPES.DRAG;
	return INPUT_TYPES.API;
}
