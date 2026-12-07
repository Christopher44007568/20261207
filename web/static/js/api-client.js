export class ApiError extends Error {
	constructor(message, { status, code, payload, timedOut } = {}) {
		super(message);
		this.name = 'ApiError';
		this.status = status ?? 0;
		this.code = code || 'unknown_error';
		this.payload = payload || null;
		this.timedOut = Boolean(timedOut);
	}
}

// Mock API client. Every request is abortable; a newer request supersedes an
// in-flight one so stale responses can never patch the DOM.
export class MockApiClient {
	constructor(baseUrl = '', { fetchImpl, timeoutMs = 4000 } = {}) {
		this.baseUrl = baseUrl;
		this.fetchImpl = fetchImpl || globalThis.fetch.bind(globalThis);
		this.timeoutMs = timeoutMs;
		this.inflight = new Map();
		this.seq = 0;
	}

	async fetchItems(key, { scenario, limit, signal } = {}) {
		this.abort(key);
		const requestId = ++this.seq;
		const controller = new AbortController();
		const onAbort = () => controller.abort(signal?.reason);
		signal?.addEventListener('abort', onAbort, { once: true });

		const timer = setTimeout(() => controller.abort(new DOMException('timeout', 'AbortError')),
			this.timeoutMs);
		this.inflight.set(key, { controller, requestId, timer });

		const params = new URLSearchParams();
		if (scenario) params.set('scenario', scenario);
		if (limit) params.set('limit', String(limit));
		const url = `${this.baseUrl}/api/items${params.size ? `?${params}` : ''}`;

		try {
			const response = await this.fetchImpl(url, {
				method: 'GET',
				signal: controller.signal,
				headers: { Accept: 'application/json' },
			});
			const payload = await response.json().catch(() => null);
			if (!response.ok) {
				throw new ApiError(payload?.error?.message || `HTTP ${response.status}`, {
					status: response.status,
					code: payload?.error?.code || `http_${response.status}`,
					payload,
				});
			}
			if (!payload || payload.ok !== true) {
				throw new ApiError('malformed success payload', {
					status: response.status,
					code: 'malformed_payload',
					payload,
				});
			}
			// An empty result is a valid response, not an error.
			return { requestId, items: Array.isArray(payload.items) ? payload.items : [], scenario: payload.scenario };
		} catch (error) {
			if (controller.signal.aborted) {
				const reason = controller.signal.reason;
				const timedOut = reason instanceof Error && reason.message === 'timeout';
				throw new ApiError(timedOut ? 'request timed out' : 'request aborted', {
					code: timedOut ? 'timeout' : 'aborted',
					timedOut,
				});
			}
			if (error instanceof ApiError) throw error;
			throw new ApiError(error.message || 'network error', { code: 'network_error' });
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener('abort', onAbort);
			const current = this.inflight.get(key);
			if (current?.requestId === requestId) this.inflight.delete(key);
		}
	}

	abort(key) {
		const entry = this.inflight.get(key);
		if (!entry) return;
		clearTimeout(entry.timer);
		entry.controller.abort(new DOMException('superseded', 'AbortError'));
		this.inflight.delete(key);
	}

	abortAll() {
		for (const key of Array.from(this.inflight.keys())) this.abort(key);
	}

	// Retry helper with exponential backoff; aborts immediately on signal.
	async fetchItemsWithRetry(key, options = {}, { retries = 2, baseDelayMs = 120 } = {}) {
		let attempt = 0;
		// The loop keeps a single key so each retry supersedes the previous one.
		for (;;) {
			try {
				return await this.fetchItems(key, options);
			} catch (error) {
				const retryable = error.code === 'aborted' ? false :
					(error.status >= 500 || error.timedOut || error.code === 'network_error');
				if (!retryable || attempt >= retries || options.signal?.aborted) throw error;
				const delay = baseDelayMs * 2 ** attempt;
				await new Promise((resolve, reject) => {
					const timer = setTimeout(resolve, delay);
					options.signal?.addEventListener('abort',
						() => { clearTimeout(timer); reject(error); }, { once: true });
				});
				attempt += 1;
			}
		}
	}
}
