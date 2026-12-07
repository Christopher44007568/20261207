import test from "node:test";
import assert from "node:assert/strict";
import { DomFocusRelay } from "../src/index.js";

class FakeElement {
  constructor(tagName, document) {
    this.tagName = tagName;
    this.document = document;
    this.attributes = new Map();
    this.style = {};
    this.textContent = "";
    this.children = [];
    this.focused = 0;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name);
  }

  appendChild(child) {
    this.children.push(child);
    child.parent = this;
    return child;
  }

  focus() {
    this.focused += 1;
    this.document.activeElement = this;
  }
}

class FakeDocument {
  constructor() {
    this.body = new FakeElement("body", this);
    this.activeElement = null;
  }

  createElement(tagName) {
    return new FakeElement(tagName, this);
  }

  querySelector(selector) {
    const match = selector.match(/\[data-focus-id="(.+)"\]/);
    if (!match) {
      return null;
    }
    const wanted = match[1];
    const walk = (element) => {
      if (element.getAttribute?.("data-focus-id") === wanted) {
        return element;
      }
      for (const child of element.children) {
        const found = walk(child);
        if (found) {
          return found;
        }
      }
      return null;
    };
    return walk(this.body);
  }
}

function makeStep(op, { updatedRegions, previousFocusId, before, after, triggerId } = {}) {
  return {
    runId: "run-dom",
    op,
    triggerId,
    updatedRegions: updatedRegions ?? ["list"],
    previousFocusId,
    regionsBefore: before,
    regionsAfter: after,
  };
}

function tree(ids) {
  return [
    {
      id: "list",
      kind: "list",
      priority: 1,
      order: 1,
      fallbackId: "list-container",
      controls: [
        ...ids.map((id) => ({
          id,
          kind: "listitem",
          label: id,
          focusable: true,
          regionId: "list",
        })),
        {
          id: "list-container",
          kind: "region",
          label: "列表容器",
          focusable: true,
          regionId: "list",
          isContainer: true,
        },
      ],
    },
  ];
}

test("DOM relay moves real element focus and creates an aria-live announcer", () => {
  const document = new FakeDocument();
  const listItem = document.createElement("button");
  listItem.setAttribute("data-focus-id", "item-1");
  document.body.appendChild(listItem);

  const relay = new DomFocusRelay(document, { initialFocusId: "item-0" });
  relay.beginRun("run-dom");
  const liveRegion = document.body.children.find(
    (element) => element.getAttribute("role") === "status",
  );
  assert.ok(liveRegion, "an aria-live status region must be created");
  assert.equal(liveRegion.getAttribute("aria-live"), "polite");

  const decision = relay.apply(
    makeStep("filter", {
      previousFocusId: "item-0",
      before: tree(["item-0"]),
      after: tree(["item-1"]),
    }),
  );

  assert.equal(decision.focusId, "item-1");
  assert.equal(document.activeElement, listItem);
  assert.equal(listItem.focused, 1);
  assert.match(liveRegion.textContent, /焦点/);
});

test("missing target never focuses body; it announces the reason instead", () => {
  const document = new FakeDocument();
  const relay = new DomFocusRelay(document, { initialFocusId: "item-0" });
  relay.beginRun("run-dom");

  const decision = relay.apply(
    makeStep("remove_control", {
      previousFocusId: "item-0",
      before: tree(["item-0"]),
      after: tree(["item-2"]),
    }),
  );

  assert.notEqual(document.activeElement, document.body);
  assert.equal(document.activeElement, null);
  const liveRegion = document.body.children.find(
    (element) => element.getAttribute("role") === "status",
  );
  assert.ok(liveRegion.textContent.includes("已不存在") || decision.announce.includes("移除"));
});
