import assert from "node:assert/strict";
import test from "node:test";

import {
  ComponentStateStore,
  SnapshotMigrationError,
  SnapshotVersionError,
} from "../src/component-state.js";

function stableState(store) {
  const snapshot = store.serialize();
  delete snapshot.savedAt;
  return snapshot;
}

test("序列化保存展开项、选择、草稿和局部滚动", () => {
  const store = new ComponentStateStore({ componentVersion: 2 });
  store.setExpanded("item-1", true);
  store.setExpanded("item-2", true);
  store.setExpanded("item-2", false);
  store.setSelected("item-3", true);
  store.setDraft("workspace-notes", "未提交的输入");
  store.setDraft("item:item-1", "局部草稿");
  store.setScrollPosition("item-list", { top: 120, left: 4 });
  store.setScrollPosition("detail-scroll", { top: 33 });

  const snapshot = store.serialize();
  assert.deepEqual(snapshot.expandedItems, ["item-1"]);
  assert.deepEqual(snapshot.selectedItems, ["item-3"]);
  assert.equal(snapshot.drafts["workspace-notes"], "未提交的输入");
  assert.equal(snapshot.drafts["item:item-1"], "局部草稿");
  assert.deepEqual(snapshot.scrollPositions["item-list"], {
    top: 120,
    left: 4,
  });
  assert.deepEqual(snapshot.scrollPositions["detail-scroll"], {
    top: 33,
    left: 0,
  });
});

test("旧版快照迁移并保留未知属性与告警", () => {
  const warnings = [];
  const store = new ComponentStateStore({
    componentVersion: 2,
    onWarning: (warning) => warnings.push(warning),
  });
  const legacy = {
    version: 1,
    expanded: ["item-1"],
    selected: ["item-2"],
    draft: { "workspace-notes": "旧草稿" },
    scroll: { "item-list": 48 },
    filters: { "item-list": "selected" },
    legacyOptIn: { enabled: true },
  };

  store.restore(legacy);
  const restored = store.serialize();
  assert.equal(restored.componentVersion, 2);
  assert.deepEqual(restored.expandedItems, ["item-1"]);
  assert.deepEqual(restored.selectedItems, ["item-2"]);
  assert.equal(restored.drafts["workspace-notes"], "旧草稿");
  assert.deepEqual(restored.scrollPositions["item-list"], {
    top: 48,
    left: 0,
  });
  assert.equal(restored.filters["item-list"], "selected");
  assert.deepEqual(restored.legacyOptIn, { enabled: true });
  assert.ok(
    warnings.some(
      (warning) =>
        warning.code === "unknown-property" &&
        warning.property === "legacyOptIn",
    ),
  );
});

test("自定义迁移丢弃未知属性时仍会保留并告警", () => {
  const warnings = [];
  const store = new ComponentStateStore({
    componentVersion: 2,
    migrations: {
      1: () => ({
        componentVersion: 2,
        expandedItems: ["migrated"],
        selectedItems: [],
        drafts: {},
        scrollPositions: {},
      }),
    },
    onWarning: (warning) => warnings.push(warning),
  });

  store.restore({
    version: 1,
    expanded: ["old"],
    futurePanel: { visible: false },
  });
  assert.deepEqual(store.serialize().expandedItems, ["migrated"]);
  assert.deepEqual(store.serialize().futurePanel, { visible: false });
  assert.equal(
    warnings.filter((warning) => warning.property === "futurePanel").length,
    1,
  );
});

test("迁移失败不覆盖当前完整状态", () => {
  const store = new ComponentStateStore({
    componentVersion: 2,
    migrations: {
      1: () => {
        throw new Error("migration boom");
      },
    },
  });
  store.setExpanded("keep-1", true);
  store.setSelected("keep-2", true);
  store.setDraft("workspace-notes", "keep draft");
  store.setScrollPosition("item-list", { top: 77 });
  const before = stableState(store);

  assert.throws(
    () => store.restore({ version: 1, expanded: ["new"] }),
    (error) =>
      error instanceof SnapshotMigrationError &&
      error.code === "snapshot-migration-failed",
  );
  assert.deepEqual(stableState(store), before);
});

test("较新版本快照被拒绝且当前状态不变", () => {
  const store = new ComponentStateStore({ componentVersion: 2 });
  store.setSelected("current", true);
  const before = stableState(store);
  assert.throws(
    () => store.restore({ componentVersion: 3, selectedItems: ["future"] }),
    (error) =>
      error instanceof SnapshotVersionError &&
      error.details.sourceVersion === 3,
  );
  assert.deepEqual(stableState(store), before);
});

test("替换对象后保存的 ID、选择、展开和草稿保持同步", () => {
  const store = new ComponentStateStore({ componentVersion: 2 });
  store.setExpanded("item-1", true);
  store.setSelected("item-1", true);
  store.setDraft("item:item-1", "keep this draft");
  store.setFilter("item-list", "selected");
  store.replaceId("item-1", "replacement");

  const snapshot = store.serialize();
  assert.deepEqual(snapshot.expandedItems, ["replacement"]);
  assert.deepEqual(snapshot.selectedItems, ["replacement"]);
  assert.equal(snapshot.drafts["item:replacement"], "keep this draft");
  assert.equal(snapshot.filters["item-list"], "selected");
});
