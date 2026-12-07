import { test } from "node:test";
import assert from "node:assert/strict";

import { Announcer } from "../js/announcer.js";

function makeTimers() {
  let now = 0;
  const timers = new Map();
  return {
	setTimeout: (fn) => {
	  const id = ++now;
	  timers.set(id, fn);
	  return id;
	},
	clearTimeout: (id) => timers.delete(id),
	runAll: () => {
	  for (const fn of [...timers.values()]) {
		timers.clear();
		fn();
	  }
	},
	pending: () => timers.size,
  };
}

function fakeDocument() {
  const removed = [];
  const listeners = new Map();
  const node = (tag) => ({
	tag,
	textContent: "",
	attributes: {},
	children: [],
	parentNode: null,
	className: "",
	setAttribute(name, value) {
	  this.attributes[name] = value;
	},
	appendChild(child) {
	  child.parentNode = this;
	  this.children.push(child);
	},
	removeChild(child) {
	  removed.push(child);
	  this.children = this.children.filter((item) => item !== child);
	},
  });
  const doc = {
	body: node("body"),
	createElement: (tag) => node(tag),
	defaultView: {
	  addEventListener: (name, fn) => listeners.set(name, fn),
	  removeEventListener: (name) => listeners.delete(name),
	  MutationObserver: class {
		constructor() {
		  this.observing = false;
		}
		observe() {
		  this.observing = true;
		}
		disconnect() {
		  this.observing = false;
		}
	  },
	},
  };
  return { doc, removed, listeners };
}

function summary(overrides = {}) {
  return {
	revision: 1,
	announcement: "第 3 行，名称：记录 3；共 100 行 5 列",
	current: { row: 3, column: "name", value: "记录 3" },
	sort: [],
	selection: { start: 0, end: 0 },
	...overrides,
  };
}

test("recycled identical cell is spoken only once", () => {
  const timers = makeTimers();
  const { doc } = fakeDocument();
  const announcer = new Announcer({
	document: doc,
	setTimeout: timers.setTimeout,
	clearTimeout: timers.clearTimeout,
  });
  announcer.attach(doc.body);
  const region = doc.body.children[0];

  announcer.schedule(summary());
  announcer.flush();
  assert.equal(region.textContent, "第 3 行，名称：记录 3；共 100 行 5 列");

  // A second DOM recycling event for the same identity must stay silent.
  announcer.schedule(summary());
  announcer.flush();
  assert.equal(region.textContent, "第 3 行，名称：记录 3；共 100 行 5 列");
  assert.equal(timers.pending(), 0);
});

test("rapid row movement coalesces to the final position", () => {
  const timers = makeTimers();
  const { doc } = fakeDocument();
  const announcer = new Announcer({
	document: doc,
	setTimeout: timers.setTimeout,
	clearTimeout: timers.clearTimeout,
  });
  announcer.attach(doc.body);
  const region = doc.body.children[0];

  for (let row = 1; row <= 10; row += 1) {
	announcer.schedule(
	  summary({
		announcement: `第 ${row} 行`,
		current: { row, column: "name", value: `记录 ${row}` },
	  }),
	);
  }
  assert.equal(timers.pending(), 1, "only one coalesced timer remains");
  timers.runAll();
  assert.equal(region.textContent, "第 10 行");
});

test("sort and selection changes produce new speech", () => {
  const timers = makeTimers();
  const { doc } = fakeDocument();
  const announcer = new Announcer({
	document: doc,
	setTimeout: timers.setTimeout,
	clearTimeout: timers.clearTimeout,
  });
  announcer.attach(doc.body);
  const region = doc.body.children[0];

  announcer.schedule(summary());
  announcer.flush();

  announcer.schedule(
	summary({
	  revision: 2,
	  sort: [{ column: "id", order: "desc" }],
	  announcement: "第 3 行；排序：编号降序",
	}),
  );
  announcer.flush();
  assert.equal(region.textContent, "第 3 行；排序：编号降序");

  announcer.schedule(
	summary({
	  revision: 3,
	  selection: { start: 1, end: 5 },
	  announcement: "已选择第 1 到 5 行，共 5 行",
	}),
  );
  announcer.flush();
  assert.equal(region.textContent, "已选择第 1 到 5 行，共 5 行");
});

test("leaving the table cancels pending and follow-up speech", () => {
  const timers = makeTimers();
  const { doc } = fakeDocument();
  const announcer = new Announcer({
	document: doc,
	setTimeout: timers.setTimeout,
	clearTimeout: timers.clearTimeout,
  });
  announcer.attach(doc.body);
  const region = doc.body.children[0];

  announcer.schedule(summary());
  announcer.leaveTable();
  assert.equal(timers.pending(), 0);
  assert.equal(region.textContent, "");

  // Scheduled after exit: nothing may reach the live region.
  announcer.schedule(summary({ announcement: "不应被朗读" }));
  timers.runAll();
  assert.equal(region.textContent, "");
});

test("failure is announced honestly, never as a complete summary", () => {
  const timers = makeTimers();
  const { doc } = fakeDocument();
  const announcer = new Announcer({
	document: doc,
	setTimeout: timers.setTimeout,
	clearTimeout: timers.clearTimeout,
  });
  announcer.attach(doc.body);
  const region = doc.body.children[0];

  announcer.schedule(summary());
  announcer.flush();
  const spokenBefore = region.textContent;

  announcer.announceFailure(
	new Error("并发修改导致摘要过期"),
	{ code: "conflict" },
  );
  assert.match(region.textContent, /表格摘要更新失败/);
  assert.match(region.textContent, /并发修改导致摘要过期/);
  assert.notEqual(region.textContent, spokenBefore);
});

test("destroy releases live region, observer and window listener", () => {
  const timers = makeTimers();
  const { doc, removed, listeners } = fakeDocument();
  const announcer = new Announcer({
	document: doc,
	setTimeout: timers.setTimeout,
	clearTimeout: timers.clearTimeout,
  });
  announcer.attach(doc.body);
  assert.equal(listeners.size, 1);

  announcer.schedule(summary());
  announcer.destroy();

  assert.equal(timers.pending(), 0);
  assert.equal(removed.length, 1, "live region removed from DOM");
  assert.equal(listeners.size, 0, "window listener detached");

  // Post-destroy calls are inert and cannot throw.
  announcer.schedule(summary());
  announcer.announceFailure(new Error("x"));
  announcer.leaveTable();
  assert.equal(timers.pending(), 0);
});
