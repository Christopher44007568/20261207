import assert from "node:assert/strict";
import test from "node:test";

import { createIdleCompatibility } from "../web/js/idle.js";

test("缺少 requestIdleCallback 时使用 setTimeout 兼容层", () => {
  const timers = [];
  const idle = createIdleCompatibility(
    {},
    {
      now: () => 0,
      setTimeout: (callback, delay) => {
        timers.push({ callback, delay });
        return 17;
      },
      clearTimeout: () => {},
    },
  );

  assert.equal(idle.mode, "setTimeout");
  let received = null;
  idle.request((deadline) => {
    received = deadline;
  }, { timeout: 900 });
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 0);

  timers[0].callback();
  assert.equal(typeof received.timeRemaining, "function");
  assert.equal(received.timeRemaining(), 8);
});

test("原生 requestIdleCallback 优先，并支持取消", () => {
  let requested = null;
  let canceled = null;
  const scope = {
    requestIdleCallback(callback, options) {
      requested = { callback, options };
      return 42;
    },
    cancelIdleCallback(id) {
      canceled = id;
    },
  };
  const idle = createIdleCompatibility(scope);
  const handle = idle.request(() => {}, { timeout: 600 });

  assert.equal(idle.mode, "requestIdleCallback");
  assert.equal(requested.options.timeout, 600);
  assert.equal(handle.id, 42);
  handle.cancel();
  assert.equal(canceled, 42);
});

test("回退调度器可以取消尚未触发的定时器", () => {
  const timers = new Map();
  let nextId = 1;
  const idle = createIdleCompatibility(
    {},
    {
      now: () => 0,
      setTimeout: (callback) => {
        const id = nextId++;
        timers.set(id, callback);
        return id;
      },
      clearTimeout: (id) => timers.delete(id),
    },
  );
  const handle = idle.request(() => {
    throw new Error("不应执行");
  });
  handle.cancel();
  assert.equal(timers.size, 0);
});
