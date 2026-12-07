import assert from "node:assert/strict";
import test from "node:test";

import {
  ComponentStateStore,
  SnapshotMigrationError,
} from "../src/component-state.js";
import { ComponentStateLoader } from "../src/component-state-loader.js";

function response(body) {
  return {
    ok: true,
    status: 200,
    async json() {
      return body;
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function stableState(store) {
  const snapshot = store.serialize();
  delete snapshot.savedAt;
  return snapshot;
}

function seed(store) {
  store.setExpanded("old-expanded", true);
  store.setSelected("old-selected", true);
  store.setDraft("workspace-notes", "old draft");
  store.setScrollPosition("item-list", { top: 88, left: 0 });
}

test("迟到结果被忽略并保留最新完整版本", async () => {
  const requests = [];
  const fetchImpl = (url) => {
    const pending = deferred();
    requests.push({ url, pending });
    return pending.promise;
  };
  const store = new ComponentStateStore({ componentVersion: 2 });
  seed(store);
  const loader = new ComponentStateLoader({
    store,
    baseUrl: "http://local.test",
    fetchImpl,
  });

  const oldLoad = loader.loadVersion(2, { requestId: "old" });
  const newLoad = loader.loadVersion(2, { requestId: "new" });
  assert.equal(requests.length, 2);

  requests[1].pending.resolve(
    response({
      requestedVersion: 2,
      snapshot: {
        componentVersion: 2,
        expandedItems: ["new-expanded"],
        selectedItems: ["new-selected"],
        drafts: { "workspace-notes": "new draft" },
        scrollPositions: { "item-list": { top: 12, left: 0 } },
      },
    }),
  );
  const newest = await newLoad;
  assert.equal(newest.status, "applied");
  assert.deepEqual(stableState(store), {
    schema: "component-state/v2",
    componentId: "component",
    componentVersion: 2,
    expandedItems: ["new-expanded"],
    selectedItems: ["new-selected"],
    drafts: { "workspace-notes": "new draft" },
    scrollPositions: { "item-list": { top: 12, left: 0 } },
    filters: {},
  });

  const beforeLate = stableState(store);
  requests[0].pending.resolve(
    response({
      requestedVersion: 2,
      snapshot: {
        componentVersion: 2,
        expandedItems: ["late-expanded"],
        selectedItems: ["late-selected"],
        drafts: { "workspace-notes": "late draft" },
        scrollPositions: { "item-list": { top: 400, left: 0 } },
      },
    }),
  );
  const late = await oldLoad;
  assert.equal(late.status, "ignored-late");
  assert.deepEqual(stableState(store), beforeLate);
});

test("取消单个请求不影响并行请求且不覆盖当前状态", async () => {
  const abortable = [];
  const keepPending = deferred();
  const fetchImpl = (url, options) => {
    if (options.method === "POST") {
      return Promise.resolve(response({ cancelled: true }));
    }
    if (url.includes("requestId=cancel-me")) {
      return new Promise((resolve, reject) => {
        const pending = { resolve, reject };
        abortable.push(pending);
        options.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    }
    return keepPending.promise;
  };
  const store = new ComponentStateStore({ componentVersion: 2 });
  seed(store);
  const before = stableState(store);
  const loader = new ComponentStateLoader({
    store,
    baseUrl: "http://local.test",
    fetchImpl,
  });

  const cancelMe = loader.loadVersion(2, { requestId: "cancel-me" });
  const keepMe = loader.loadVersion(2, { requestId: "keep-me" });
  assert.equal(loader.cancel("cancel-me"), true);
  assert.equal((await cancelMe).status, "cancelled");
  assert.deepEqual(stableState(store), before);

  keepPending.resolve(
    response({
      requestedVersion: 2,
      snapshot: {
        componentVersion: 2,
        selectedItems: ["parallel-result"],
      },
    }),
  );
  const kept = await keepMe;
  assert.equal(kept.status, "applied");
  assert.deepEqual(store.serialize().selectedItems, ["parallel-result"]);
  assert.deepEqual(loader.activeRequestIds, []);
});

test("加载链路迁移失败时保持当前状态", async () => {
  const store = new ComponentStateStore({
    componentVersion: 2,
    migrations: {
      1: () => {
        throw new Error("cannot migrate");
      },
    },
  });
  seed(store);
  const before = stableState(store);
  const loader = new ComponentStateLoader({
    store,
    baseUrl: "http://local.test",
    fetchImpl: async () =>
      response({
        requestedVersion: 1,
        snapshot: {
          version: 1,
          expanded: ["new"],
          selected: ["new"],
        },
      }),
  });

  await assert.rejects(
    loader.loadVersion(1, { requestId: "bad-migration" }),
    (error) => error instanceof SnapshotMigrationError,
  );
  assert.deepEqual(stableState(store), before);
});
