import { test } from "node:test";
import assert from "node:assert/strict";
import { actionFromEvent, SHORTCUT_HELP } from "../../web/js/keyboard.js";

function event(overrides = {}) {
  return {
    key: "",
    code: "",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    target: { tagName: "BODY", isContentEditable: false },
    preventDefault() {},
    ...overrides,
  };
}

test("数字键 1-6 映射为标签快捷选择", () => {
  for (const key of ["1", "2", "3", "4", "5", "6"]) {
    assert.deepEqual(actionFromEvent(event({ key })), { type: "label", key });
  }
  assert.equal(actionFromEvent(event({ key: "7" })), null);
  assert.equal(actionFromEvent(event({ key: "0" })), null);
});

test("下一条/上一条有多组键盘别名", () => {
  assert.deepEqual(actionFromEvent(event({ key: "ArrowRight" })), { type: "next" });
  assert.deepEqual(actionFromEvent(event({ key: "ArrowDown" })), { type: "next" });
  assert.deepEqual(actionFromEvent(event({ key: "n" })), { type: "next" });
  assert.deepEqual(actionFromEvent(event({ key: "N" })), { type: "next" });
  assert.deepEqual(actionFromEvent(event({ key: "j" })), { type: "next" });
  assert.deepEqual(actionFromEvent(event({ key: "Enter" })), { type: "next" });

  assert.deepEqual(actionFromEvent(event({ key: "ArrowLeft" })), { type: "prev" });
  assert.deepEqual(actionFromEvent(event({ key: "ArrowUp" })), { type: "prev" });
  assert.deepEqual(actionFromEvent(event({ key: "p" })), { type: "prev" });
  assert.deepEqual(actionFromEvent(event({ key: "k" })), { type: "prev" });
});

test("Shift+方向键映射为范围扩展", () => {
  assert.deepEqual(
    actionFromEvent(event({ key: "ArrowRight", shiftKey: true })),
    { type: "extend", delta: 1 },
  );
  assert.deepEqual(
    actionFromEvent(event({ key: "ArrowUp", shiftKey: true })),
    { type: "extend", delta: -1 },
  );
});

test("批量/撤销/全选/续跑/帮助快捷键", () => {
  assert.deepEqual(
    actionFromEvent(event({ key: "Enter", ctrlKey: true })),
    { type: "batch" },
  );
  assert.deepEqual(
    actionFromEvent(event({ key: "z", ctrlKey: true })),
    { type: "undo" },
  );
  assert.deepEqual(
    actionFromEvent(event({ key: "a", ctrlKey: true })),
    { type: "select-all" },
  );
  assert.deepEqual(actionFromEvent(event({ key: "r" })), { type: "retry" });
  assert.deepEqual(actionFromEvent(event({ key: "R" })), { type: "retry" });
  assert.deepEqual(actionFromEvent(event({ key: "x" })), { type: "toggle-select" });
  assert.deepEqual(actionFromEvent(event({ key: "b" })), { type: "batch" });
  assert.deepEqual(actionFromEvent(event({ key: "B" })), { type: "batch" });
  assert.deepEqual(actionFromEvent(event({ key: "u" })), { type: "undo" });
  assert.deepEqual(actionFromEvent(event({ key: "U" })), { type: "undo" });
  assert.deepEqual(actionFromEvent(event({ key: "?" })), { type: "help" });
  assert.deepEqual(
    actionFromEvent(event({ key: "/", code: "Slash", shiftKey: true })),
    { type: "help" },
  );
  assert.deepEqual(actionFromEvent(event({ key: "F1" })), { type: "help" });
  assert.deepEqual(actionFromEvent(event({ key: "Escape" })), {
    type: "escape",
    modalOpen: false,
  });
});

test("输入控件内不劫持字母数字，但 Escape 仍可用", () => {
  const input = { tagName: "INPUT", isContentEditable: false };
  assert.equal(actionFromEvent(event({ key: "1", target: input })), null);
  assert.equal(actionFromEvent(event({ key: "r", target: input })), null);
  assert.equal(actionFromEvent(event({ key: "ArrowDown", target: { tagName: "SELECT" } })), null);
  assert.deepEqual(
    actionFromEvent(event({ key: "Escape", target: input })),
    { type: "escape", modalOpen: false },
  );
});

test("焦点在按钮上时 Enter 交给原生点击，避免重复跳转", () => {
  const button = { tagName: "BUTTON" };
  assert.equal(actionFromEvent(event({ key: "Enter", target: button })), null);
  // 数字键在按钮聚焦时仍可快捷选标签
  assert.deepEqual(actionFromEvent(event({ key: "2", target: button })), {
    type: "label",
    key: "2",
  });
});

test("帮助弹窗打开时除 Escape 外不触发其他动作", () => {
  assert.equal(actionFromEvent(event({ key: "1" }), { modalOpen: true }), null);
  assert.equal(actionFromEvent(event({ key: "r" }), { modalOpen: true }), null);
  assert.deepEqual(
    actionFromEvent(event({ key: "Escape" }), { modalOpen: true }),
    { type: "escape", modalOpen: true },
  );
});

test("快捷键说明表覆盖全部核心操作", () => {
  const text = JSON.stringify(SHORTCUT_HELP);
  for (const keyword of ["标签", "下一条", "上一条", "选择范围", "批量确认", "续跑", "撤销"]) {
    assert.ok(text.includes(keyword), `帮助表包含「${keyword}」`);
  }
});
