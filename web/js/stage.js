// stage.js — the live fixture: a <slot-debug-host> custom element with an
// open Shadow Root containing a default <slot>. The trigger button is light
// DOM projected into that slot. The seven business listeners are registered
// in canonical propagation order through the read-only recorder.

import { semanticNodeId } from "./recorder.js";

const SHADOW_STYLE = `
  :host { display: block; }
  .sdd-wrap { border: 2px solid #3d5a8a; border-radius: 12px; padding: 12px; background: rgba(91,140,255,.06); }
  .sdd-label { display: block; font: 11px/1.4 ui-monospace, Menlo, Consolas, monospace; color: #8fb0e8; margin-bottom: 8px; word-break: break-all; }
  .sdd-slot-shell { border: 2px dashed #34c9a0; border-radius: 10px; padding: 14px; background: rgba(126,224,195,.07); min-height: 58px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; }
  .sdd-slot-shell::before { content: "<slot> 插槽分配点"; font: 10px ui-monospace, Menlo, Consolas, monospace; color: #6fd8bd; letter-spacing: .5px; }
  .sdd-slot-hint { font: 10.5px ui-monospace, Menlo, Consolas, monospace; color: #5fa892; }
`;

const SHADOW_HTML = `
  <style>${SHADOW_STYLE}</style>
  <div class="sdd-wrap" data-node="shadow-wrap">
    <span class="sdd-label">#shadow-root · &lt;slot-debug-host&gt; · mode: open</span>
    <div class="sdd-slot-shell" data-node="slot-shell">
      <slot data-node="slot"></slot>
      <span class="sdd-slot-hint">assigned: button#triggerBtn（Light DOM 子节点）</span>
    </div>
  </div>
`;

export const SCENARIO_LISTENERS = [
  {
    id: "L-target",
    name: "目标按钮监听 · onTriggerClick",
    nodeKey: "target",
    phase: "bubble",
    note: "事件起点：点击被分配到插槽的 Light DOM 按钮",
    handler: () => "目标节点收到 click（AT_TARGET）",
  },
  {
    id: "L-slot",
    name: "插槽分配节点监听 · onSlotBubble",
    nodeKey: "slot",
    phase: "bubble",
    note: "穿过插槽分配点：slotted 节点在此进入 Shadow 树路径",
    handler: () => "slot 收到冒泡事件，composedPath 在此插入 <slot>",
  },
  {
    id: "L-root",
    name: "Shadow Root 监听 · onRootBubble",
    nodeKey: "root",
    phase: "bubble",
    note: "事件经过 Shadow Root，仍保持 composed 路径",
    handler: () => "ShadowRoot 冒泡监听被触发",
  },
  {
    id: "L-host",
    name: "宿主监听 · onHostBubble",
    nodeKey: "host",
    phase: "bubble",
    note: "越过 Shadow 边界回到宿主元素（调试器关键里程碑）",
    handler: () => "宿主 <slot-debug-host> 收到冒泡事件",
  },
  {
    id: "L-outer",
    name: "外层祖先监听 · onOuterBubble",
    nodeKey: "outer",
    phase: "bubble",
    note: "继续向宿主外层 Light DOM 祖先冒泡",
    handler: () => "div#outer-ancestor 收到冒泡事件",
  },
  {
    id: "L-doc",
    name: "文档监听 · onDocumentBubble",
    nodeKey: "doc",
    phase: "bubble",
    note: "到达 document",
    handler: () => "#document 收到冒泡事件",
  },
  {
    id: "L-win",
    name: "窗口监听 · onWindowBubble",
    nodeKey: "win",
    phase: "bubble",
    note: "到达 window，完整路径结束",
    handler: () => "#window 收到冒泡事件，完整路径闭环",
  },
];

export function defineSlotDebugHost() {
  if (customElements.get("slot-debug-host")) return;
  class SlotDebugHost extends HTMLElement {
    constructor() {
      super();
      const root = this.attachShadow({ mode: "open" });
      root.innerHTML = SHADOW_HTML;
    }
  }
  customElements.define("slot-debug-host", SlotDebugHost);
}

/**
 * Build the fixture stage and register the canonical listeners with the
 * recorder. Returns the resolved DOM nodes and a focus-safe synthetic trigger
 * (dispatchEvent never moves focus, unlike element.click()/real clicks).
 */
export function mountStage(recorder) {
  defineSlotDebugHost();
  const host = document.getElementById("debugHost");
  const root = host?.shadowRoot;
  if (!root) throw new Error("slot-debug-host Shadow Root 未就绪");
  const nodes = {
    target: document.getElementById("triggerBtn"),
    slot: root.querySelector("slot"),
    slotShell: root.querySelector('[data-node="slot-shell"]'),
    wrap: root.querySelector('[data-node="shadow-wrap"]'),
    root,
    host,
    outer: document.getElementById("outerAncestor"),
    doc: document,
    win: window,
  };

  for (const def of SCENARIO_LISTENERS) {
    const node = nodes[def.nodeKey];
    if (!node) throw new Error(`舞台节点缺失：${def.nodeKey}`);
    recorder.registerBusiness({
      id: def.id,
      name: def.name,
      phase: def.phase,
      node,
      nodeId: semanticNodeId(node),
      handler: def.handler,
    });
  }

  return {
    nodes,
    /** Dispatch a composed click without calling focus() or .click(). */
    triggerSafe() {
      const event = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        composed: true,
        detail: { source: "debugger-safe-dispatch" },
      });
      nodes.target.dispatchEvent(event);
      return event;
    },
  };
}
