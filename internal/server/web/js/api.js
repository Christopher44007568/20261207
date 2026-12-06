// Client for the Go boundary stub. Responses stay version-shaped: v1 only
// carries border boxes while v2 carries margin/padding-aware snap targets.

export async function fetchVersions(fetchImpl = globalThis.fetch) {
	const response = await fetchImpl('/api/versions');
	if (!response.ok) throw new Error(`versions failed: ${response.status}`);
	return response.json();
}

export async function fetchBoundaries(params = {}, fetchImpl = globalThis.fetch) {
	const query = new URLSearchParams();
	for (const [key, value] of Object.entries(params)) {
		if (value !== undefined && value !== null && value !== '') {
			query.set(key, String(value));
		}
	}
	const url = `/api/boundaries${query.size ? `?${query}` : ''}`;
	const response = await fetchImpl(url);
	if (!response.ok) {
		const body = await response.json().catch(() => ({}));
		throw new Error(body.error || `boundaries failed: ${response.status}`);
	}
	return response.json();
}

// normalizeBoundaries maps either schema into the chapter list the UI renders.
// For v1 the client derives snap targets itself from element boundaries.
export function normalizeBoundaries(payload) {
	if (!payload || typeof payload !== 'object') {
		throw new Error('invalid boundary payload');
	}
	if (payload.version === 'v1') {
		return {
			version: 'v1',
			schema: payload.schema,
			chapters: payload.boundaries.map((item) => ({
				id: item.chapter_id,
				index: item.index,
				title: `第 ${item.index + 1} 章`,
				offsetX: item.start_x,
				width: item.end_x - item.start_x,
				height: item.bottom - item.top,
				snapable: true,
			})),
			serverTargets: null,
		};
	}
	return {
		version: 'v2',
		schema: payload.schema,
		chapters: payload.chapters.map((chapter) => ({ ...chapter })),
		serverTargets: payload.targets.map((target) => ({ ...target })),
		scrollPadding: payload.scrollPadding,
		scrollMargin: payload.scrollMargin,
	};
}
