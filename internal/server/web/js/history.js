// Edit history for the scroll snap editor.
// A snapshot covers the full restorable state: snap configuration, chapter
// ordering (including deletions) and the reader's scroll position.

export function createHistory(limit = 50) {
	const stack = [];

	function snapshot(state) {
		return {
			options: structuredCloneSafe(state.options),
			chapterIds: state.chapterIds.slice(),
			scrollLeft: state.scrollLeft,
			activeChapterId: state.activeChapterId ?? null,
			snapEnabled: state.snapEnabled !== false,
			reason: state.reason || 'edit',
			at: Date.now(),
		};
	}

	function push(state) {
		stack.push(snapshot(state));
		if (stack.length > limit) stack.shift();
	return stack.length;
	}

	// pop returns the previous snapshot or null when nothing can be undone.
	function pop() {
		return stack.length ? stack.pop() : null;
	}

	function clear() {
		stack.length = 0;
	}

	return {
		push,
		pop,
		clear,
		size: () => stack.length,
		canUndo: () => stack.length > 0,
	};
}

function structuredCloneSafe(value) {
	if (typeof structuredClone === 'function') return structuredClone(value);
	return JSON.parse(JSON.stringify(value));
}

// diffChapterOrder returns deleted ids and the new ordering for history labels.
export function diffChapterOrder(beforeIds, afterIds) {
	const after = new Set(afterIds);
	return {
		deleted: beforeIds.filter((id) => !after.has(id)),
		orderChanged: beforeIds.join('|') !== afterIds.join('|'),
	};
}
