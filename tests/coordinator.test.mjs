// Node smoke test for DraftLockCoordinator with stubbed browser APIs.
import { DraftLockCoordinator } from "../web/js/lock-coordinator.js";

const localStorageData = new Map();
globalThis.localStorage = {
  getItem: (k) => (localStorageData.has(k) ? localStorageData.get(k) : null),
  setItem: (k, v) => localStorageData.set(k, String(v)),
  removeItem: (k) => localStorageData.delete(k),
};
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
};

// Simple Web Locks mock: one mutex per name, supports ifAvailable/steal/signal.
const lockState = new Map();
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
  locks: {
    request(name, opts, cb) {
      const st = lockState.get(name) || { held: false };
      lockState.set(name, st);
      return new Promise((resolve, reject) => {
        const run = async () => {
          st.held = true;
          try {
            resolve(await cb({ name, mode: "exclusive" }));
          } finally {
            st.held = false;
          }
        };
        if (opts.signal) {
          opts.signal.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError"))
          );
        }
        if (!st.held || opts.steal) {
          queueMicrotask(run); // real Web Locks grant is async
        } else if (opts.ifAvailable) {
          Promise.resolve(cb(null)).then(resolve, reject);
        } else {
          reject(new Error("would queue (not used in this test)"));
        }
      });
    },
  },
  },
});

let failures = 0;
function check(name, cond) {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) failures++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const eventsA = [];
const a = new DraftLockCoordinator({
  draftId: "d1", clientId: "tab-a", heartbeatMs: 50, staleMs: 120,
});
a.addEventListener("acquired", (e) => eventsA.push("acquired:" + e.detail.version));
await a.enter(3);
check("A acquires lock bound to v3", a.holding && eventsA.includes("acquired:3"));
check("A writes lease with version", a.readLease().version === 3);

const eventsB = [];
const b = new DraftLockCoordinator({
  draftId: "d1", clientId: "tab-b", heartbeatMs: 50, staleMs: 120,
});
b.addEventListener("readonly", (e) =>
  eventsB.push("readonly:" + e.detail.reason + ":" + e.detail.holder.label));
b.addEventListener("acquired", () => eventsB.push("acquired"));
await b.enter(3);
check("B denied while A holds, sees holder and reason",
  !b.holding && eventsB.some((x) => x.startsWith("readonly:lock-held:tab-a")));
const denied = await b.requestTakeover();
check("takeover refused while holder alive", !denied.ok && denied.reason === "holder-alive");

// Simulate A crashing: heartbeat stops (lease goes stale), no leave().
const lease = JSON.parse(localStorage.getItem("draft-lease:d1"));
lease.heartbeatAt = Date.now() - 10000;
localStorage.setItem("draft-lease:d1", JSON.stringify(lease));
check("stale lease detected", b.isHolderStale());
const took = await b.requestTakeover();
check("B takes over after holder lost connection", took.ok && b.holding);
check("lease now belongs to B", b.readLease().holderId === "tab-b");

// Session guard: callbacks of a closed session must not fire.
const eventsC = [];
const c = new DraftLockCoordinator({
  draftId: "d2", clientId: "tab-c", heartbeatMs: 50, staleMs: 120,
});
c.addEventListener("acquired", () => eventsC.push("acquired"));
const entering = c.enter(1);
c.leave();
await entering;
await sleep(20);
check("closed session never applies acquired callback",
  eventsC.length === 0 && !c.holding);

b.leave();
check("B leave clears its lease", localStorage.getItem("draft-lease:d1") === null);
check("B no longer holding", !b.holding);

process.exit(failures ? 1 : 0);
