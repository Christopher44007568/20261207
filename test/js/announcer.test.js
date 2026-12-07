import test from "node:test";
import assert from "node:assert/strict";

import { StableAnnouncer } from "../../web/js/announcer.js";
import { TestClock } from "./test-clock.js";

function view(revision, summary) {
  return { revision, summary, resultText: `结果 ${revision} 项`, focus: { id: `item-${revision}` } };
}

test("continuous changes emit only the latest stable result", () => {
  const clock = new TestClock();
  const emitted = [];
  const announcer = new StableAnnouncer({
    delay: 420,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    emit: (payload) => emitted.push(payload),
  });

  announcer.schedule(view(1, "old"));
  announcer.schedule(view(2, "older"));
  announcer.schedule(view(3, "latest"));
  clock.advance(419);
  assert.equal(emitted.length, 0);
  clock.advance(1);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].summary, "latest");
});

test("cancel invalidates the timer and never emits an expired summary", () => {
  const clock = new TestClock();
  const emitted = [];
  const announcer = new StableAnnouncer({
    delay: 420,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    emit: (payload) => emitted.push(payload),
  });

  announcer.schedule(view(1, "stale sort summary"));
  announcer.cancel("sort-cancelled");
  announcer.schedule(view(2, "restored order focus"), { delay: 0 });
  clock.advance(1000);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].summary, "restored order focus");
});

test("hidden pages drop pending announcements and do not replay them", () => {
  const clock = new TestClock();
  const emitted = [];
  let visible = true;
  const announcer = new StableAnnouncer({
    delay: 100,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    getVisible: () => visible,
    emit: (payload) => emitted.push(payload),
  });

  announcer.schedule(view(1, "before hide"));
  visible = false;
  announcer.setVisible(false);
  clock.advance(1000);
  visible = true;
  announcer.setVisible(true);
  clock.advance(1000);
  assert.equal(emitted.length, 0);
  assert.equal(announcer.lastDrop.reason, "page-hidden");

  announcer.schedule(view(2, "fresh after return"), { delay: 0 });
  clock.advance(0);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].summary, "fresh after return");
});

test("switching accessibility target carries rather than silently drops pending work", () => {
  const clock = new TestClock();
  const emitted = [];
  const announcer = new StableAnnouncer({
    delay: 200,
    target: "list",
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    emit: (payload) => emitted.push(payload),
  });

  announcer.schedule(view(1, "pending list result"));
  const switched = announcer.switchTarget("selection");
  assert.equal(switched.carried, true);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].boundary, "target-switch");
  assert.equal(emitted[0].announcementTarget, "list");

  announcer.schedule(view(2, "new target result"));
  clock.advance(200);
  assert.equal(emitted.length, 2);
  assert.equal(emitted[1].announcementTarget, "selection");
});

test("focus changes update the pending view without restarting the stability timer", () => {
  const clock = new TestClock();
  const emitted = [];
  const announcer = new StableAnnouncer({
    delay: 100,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    emit: (payload) => emitted.push(payload),
  });

  announcer.schedule(view(1, "sort summary with old focus"));
  clock.advance(50);
  assert.equal(announcer.updatePending(view(1, "sort summary with new focus")), true);
  clock.advance(50);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].summary, "sort summary with new focus");
});
