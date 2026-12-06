// Pure geometry helpers for horizontal scroll snap.
// No DOM globals are touched here so the module is trivially unit-testable.

export const SNAP_ALIGNS = ['start', 'center'];

// normalizeOptions fills editor defaults and validates enum values.
export function normalizeOptions(input = {}) {
	const align = SNAP_ALIGNS.includes(input.align) ? input.align : 'start';
	return {
		align,
		scrollPadding: toNonNegativeInt(input.scrollPadding, 24),
		scrollMargin: toNonNegativeInt(input.scrollMargin, 8),
		keyboardStep: Math.max(1, toNonNegativeInt(input.keyboardStep, 1)),
		startChapter: Math.max(0, toNonNegativeInt(input.startChapter, 0)),
		settleTolerance: Math.max(0, toNonNegativeInt(input.settleTolerance, 6)),
	};
}

function toNonNegativeInt(value, fallback) {
	const n = Number.parseInt(value, 10);
	return Number.isFinite(n) && n >= 0 ? n : fallback;
}

// targetFromBox turns a measured element box into a snap target.
// `box` needs offsetLeft/offsetWidth (and offsetHeight for metadata).
export function targetFromBox(box, index, options) {
	const { align, scrollPadding, scrollMargin } = options;
	let x;
	if (align === 'center') {
		// Center the element inside the viewport, honoring margin/padding.
		x = box.offsetLeft
			+ Math.round(box.offsetWidth / 2)
			- Math.round((box.viewportWidth || 0) / 2)
			- scrollMargin
			- scrollPadding;
	} else {
		// Mirrors scroll-snap-align: start with margin + container padding.
		x = box.offsetLeft - scrollMargin - scrollPadding;
	}
	return {
		id: box.id || `target-${index}`,
		index,
		x: Math.max(0, x),
		left: box.offsetLeft,
		right: box.offsetLeft + box.offsetWidth,
		width: box.offsetWidth,
		height: box.offsetHeight || 0,
	};
}

// recomputeTargets rebuilds every snap point from actual element boundaries.
// Call this after content size changes, chapter deletion or reordering.
export function recomputeTargets(boxes, viewportWidth, options) {
	return boxes
		.filter((box) => box && box.snapable !== false)
		.map((box, index) => targetFromBox({ ...box, viewportWidth }, index, options));
}

// nearestTarget returns the target closest to scrollLeft; ties go leftward.
export function nearestTarget(targets, scrollLeft) {
	if (!targets.length) return null;
	let best = targets[0];
	let bestDistance = Math.abs(best.x - scrollLeft);
	for (const target of targets.slice(1)) {
		const distance = Math.abs(target.x - scrollLeft);
		if (distance < bestDistance) {
			best = target;
			bestDistance = distance;
		}
	}
	return best;
}

// currentAndNext labels the current target and the one immediately after it.
export function currentAndNext(targets, scrollLeft) {
	const current = nearestTarget(targets, scrollLeft);
	if (!current) return { current: null, next: null };
	const next = targets.find((target) => target.index > current.index) || null;
	return { current, next };
}

// snapStatus distinguishes a free resting position from a snapped one.
// Resting between points in proximity mode is 'free', never a failure.
export function snapStatus(targets, scrollLeft, options) {
	const current = nearestTarget(targets, scrollLeft);
	if (!current) return 'empty';
	const onSnap = Math.abs(current.x - scrollLeft) <= options.settleTolerance;
	return onSnap ? 'on-snap' : 'free';
}

export function clampScroll(scrollLeft, maxScroll) {
	if (!Number.isFinite(scrollLeft)) return 0;
	return Math.min(Math.max(0, scrollLeft), Math.max(0, maxScroll));
}

// stepTarget resolves a relative keyboard move, clamped to the target range.
export function stepTarget(targets, fromIndex, delta) {
	if (!targets.length) return null;
	const index = Math.min(
		targets.length - 1,
		Math.max(0, fromIndex + delta),
	);
	return targets[index] || null;
}
