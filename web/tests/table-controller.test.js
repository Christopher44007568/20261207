import { test } from "node:test";
import assert from "node:assert/strict";

import { TableController } from "../js/table-controller.js";
import { TableStore } from "../js/store.js";

function immediateTimers() {
  const pending = new Map();
  let nextId = 0;
  return {
	setTimeout: (fn) => {
	  const id = ++nextId;
	  Promise.resolve().then(() => {
		if (pending.delete(id)) {
		  fn();
		}
	  });
	  pending.set(id, fn);
	  return id;
	},
	clearTimeout: (id) => {
	  pending.delete(id);
	},
  };
}

function fakeNode(tag) {
  return {
	tag,
	textContent: "",
	children: [],
	parentNode: null,
	attributes: {},
	dataset: {},
	tabIndex: -1,
	setAttribute(name, value) {
	  this.attributes[name] = value;
	},
	appendChild(child) {
	  child.parentNode = this;
	  this.children.push(child);
	},
	replaceChildren() {},
	ownerDocument: null,
  };
}

function fakeDom() {
  const doc = {
	createElement: (tag) => {
	  const node = fakeNode(tag);
	  node.ownerDocument = doc;
	  return node;
	},
	createDocumentFragment: () => fakeNode("fragment"),
	defaultView: { MutationObserver: class {
	  observe() {}
	  disconnect() {}
	} },
  };
  const body = fakeNode("tbody");
  body.ownerDocument = doc;

  const listeners = new Map();
  const root = {
	body,
	addEventListener(name, fn) {
	  listeners.set(name, fn);
	},
	removeEventListener(name) {
	  listeners.delete(name);
	},
	contains() {
	  return true;
	},
	querySelector(selector) {
	  return selector === "[data-table-body]" ? body : null;
	},
  };
  return { root, listeners, doc };
}

function abortableFetch(handler) {
  return (url, options) =>
	new Promise((resolve, reject) => {
	  const onAbort = () => {
		const error = new Error("aborted");
		error.name = "AbortError";
		reject(error);
	  };
	  if (options.signal?.aborted) {
		onAbort();
		return;
	  }
	  options.signal?.addEventListener("abort", onAbort, { once: true });
	  Promise.resolve(handler(url, options)).then(
		(value) => {
		  if (options.signal?.aborted) {
			onAbort();
		  } else {
			resolve(value);
		  }
		},
		(error) => reject(error),
	  );
	});
}

function windowPayload() {
  return {
	revision: 1,
	totalRows: 20,
	start: 1,
	end: 3,
	columns: [
	  { key: "id", name: "编号" },
	  { key: "name", name: "名称" },
	],
	rows: [
	  { id: 1, index: 1, cells: { id: "1", name: "记录 1" } },
	  { id: 2, index: 2, cells: { id: "2", name: "记录 2" } },
	  { id: 3, index: 3, cells: { id: "3", name: "记录 3" } },
	],
  };
}

function summaryPayload(row) {
  return {
	revision: 1,
	totalRows: 20,
	totalColumns: 2,
	current: { row, column: "name", value: `记录 ${row}`, display: `第 ${row} 行` },
	sort: [],
	selection: { start: 0, end: 0 },
	selectedCount: 0,
	viewStart: 1,
	viewEnd: 3,
	announcement: `第 ${row} 行，名称：记录 ${row}；共 20 行 2 列`,
  };
}

test("rapid movement speaks only the final position", async () => {
  const { root, listeners } = fakeDom();
  const timers = immediateTimers();
  const fetchFn = abortableFetch((url) => {
	if (url.includes("/window")) {
	  return {
		ok: true,
		status: 200,
		headers: { get: () => "rid" },
		json: async () => windowPayload(),
	  };
	}
	const row = store.getState().currentRow;
	return {
	  ok: true,
	  status: 200,
	  headers: { get: () => "rid" },
	  json: async () => summaryPayload(row),
	};
  });

  const store = new TableStore({ fetch: fetchFn });
  const spoken = [];
  const controller = new TableController(root, {
	store,
	fetch: fetchFn,
	navDebounce: 0,
	...timers,
  });
  controller.announcer.attach = function attach(container) {
	this.active = true;
	this.container = container;
  };
  controller.announcer.schedule = function schedule(summary) {
	this._last = summary;
  };
  controller.announcer.flush = function flush() {
	if (this._last) {
	  spoken.push(this._last.announcement);
	}
  };
  controller.announcer.leaveTable = () => {};
  controller.announcer.destroy = () => {};

  await controller.init();
  spoken.length = 0;

  for (let row = 1; row <= 5; row += 1) {
	controller.moveFocus(row, "name");
  }
  for (let i = 0; i < 6; i += 1) {
	await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(spoken.at(-1), "第 5 行，名称：记录 5；共 20 行 2 列");
  assert.equal(store.getState().currentRow, 5);
  assert.ok(listeners.has("keydown"));

  controller.destroy();
  assert.equal(listeners.size, 0, "all listeners removed on destroy");
});

test("concurrent modification failure is reported, not masked", async () => {
  const { root } = fakeDom();
  const timers = immediateTimers();
  const failures = [];
  let call = 0;
  const fetchFn = abortableFetch((url) => {
	if (url.includes("/window")) {
	  return {
		status: 200,
		headers: { get: () => "rid" },
		json: async () => windowPayload(),
	  };
	}
	call += 1;
	return {
	  ok: false,
	  status: 409,
	  headers: { get: () => "rid-conflict" },
	  json: async () => ({
		error: "表格已被其他操作修改",
		status: 409,
		requestId: "rid-conflict",
	  }),
	};
  });

  const controller = new TableController(root, {
	fetch: fetchFn,
	navDebounce: 0,
	...timers,
  });
  controller.announcer.attach = function attach(container) {
	this.active = true;
	this.container = container;
  };
  controller.announcer.announceFailure = (error) => failures.push(error);
  controller.announcer.leaveTable = () => {};
  controller.announcer.destroy = () => {};

  await controller.init();
  controller.moveFocus(4, "name");
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(failures.length > 0, "failure must reach the announcer");
  const latest = failures.at(-1);
  assert.equal(latest.code, "http_409");
  assert.match(latest.message, /表格已被其他操作修改/);
  controller.destroy();
});
