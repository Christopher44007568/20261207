import { test } from "node:test";
import assert from "node:assert/strict";

import { TableError, TableStore } from "../js/store.js";
import { computeWindow, selectionBounds, cellIdentity } from "../js/windowing.js";

function mockFetch(handler) {
  return async (url, options = {}) => {
	const result = await handler(url, options);
	return {
	  ok: result.status >= 200 && result.status < 300,
	  status: result.status,
	  headers: {
		get: (name) =>
		  name.toLowerCase() === "x-request-id"
			? result.requestId
			: null,
	  },
	  json: async () => result.body,
	};
  };
}

test("every request carries a request identity that is returned back", async () => {
  const seen = [];
  const store = new TableStore({
	requestIdProvider: () => "client-trace-1",
	fetch: mockFetch(async (url, options) => {
	  seen.push(options.headers["X-Request-Id"]);
	  return {
		status: 200,
		requestId: options.headers["X-Request-Id"],
		body: {
		  revision: 1,
		  columns: [{ key: "id", name: "编号" }],
		  rows: [],
		  totalRows: 0,
		  start: 1,
		  end: 0,
		},
	  };
	}),
  });
  await store.fetchWindow(1, 10);
  assert.deepEqual(seen, ["client-trace-1"]);
});

test("service error surfaces as TableError instead of fake data", async () => {
  const store = new TableStore({
	fetch: mockFetch(async () => ({
	  status: 409,
	  requestId: "srv-42",
	  body: { error: "摘要版本已过期", status: 409, requestId: "srv-42" },
	})),
  });
  await assert.rejects(
	() => store.fetchSummary(),
	(error) => {
	  assert.ok(error instanceof TableError);
	  assert.equal(error.code, "http_409");
	  assert.equal(error.requestId, "srv-42");
	  assert.match(error.message, /摘要版本已过期/);
	  return true;
	},
  );
});

test("superseded request is aborted before it can overwrite state", async () => {
  const signals = [];
  let resolveFirst;
  const first = new Promise((resolve) => {
	resolveFirst = resolve;
  });
  const store = new TableStore({
	fetch: (url, options) =>
	  new Promise((resolve, reject) => {
		const onAbort = () => {
		  const error = new Error("aborted");
		  error.name = "AbortError";
		  reject(error);
		};
		if (options.signal.aborted) {
		  onAbort();
		  return;
		}
		options.signal.addEventListener("abort", onAbort, { once: true });
	  signals.push(options.signal);
		const respond = () => {
		  if (options.signal.aborted) {
			onAbort();
			return;
		  }
		  resolve({
			ok: true,
			status: 200,
			headers: { get: () => "r" },
			json: async () => ({
			  revision: signals.length,
			  columns: [{ key: "id", name: "编号" }],
			  rows: [],
			  totalRows: 10,
			  start: 1,
			  end: 0,
			}),
		  });
		};
		if (signals.length === 1) {
		  first.then(respond, reject);
		} else {
		  respond();
		}
	  }),
  });

  const slow = store.fetchWindow(1, 5).catch((error) => error);
  const fast = store.fetchWindow(6, 5);
  await fast;
  resolveFirst();
  await new Promise((resolve) => setImmediate(resolve));
  const slowError = await slow;
  assert.equal(slowError.code, "aborted");
  assert.equal(signals[0].aborted, true);
  assert.equal(signals[1].aborted, false);
});

test("destroy aborts all inflight handles and blocks new work", async () => {
  const inflightRejectors = [];
  const store = new TableStore({
	fetch: (url, options) =>
	  new Promise((_, reject) => {
		inflightRejectors.push(reject);
		options.signal.addEventListener("abort", () => {
		  const error = new Error("aborted");
		  error.name = "AbortError";
		  reject(error);
		});
	  }),
  });
  const pending = store.fetchWindow(1, 5).catch((error) => error);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(inflightRejectors.length, 1);
  store.destroy();
  const error = await pending;
  assert.equal(error.code, "aborted");
  await assert.rejects(() => store.fetchWindow(1, 5), /已关闭/);
});

test("windowing math keeps stable identities under DOM recycling", () => {
  const window = computeWindow({
	totalRows: 1000,
	scrollTop: 3600,
	viewportHeight: 360,
	rowHeight: 36,
	overscan: 2,
  });
  assert.equal(window.start, 98);
  assert.equal(window.end, 111);
  assert.equal(window.offsetY, 98 * 36);

  assert.deepEqual(selectionBounds([9, 3, 7]), { start: 3, end: 9 });
  assert.deepEqual(selectionBounds([]), { start: 0, end: 0 });
  assert.equal(cellIdentity(42, "name"), "r42:cname");
});
