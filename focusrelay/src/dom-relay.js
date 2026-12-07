import { DomAnnouncer } from "./announcer.js";
import { FocusRelay } from "./focus-relay.js";

const FOCUS_ID_ATTRIBUTE = "data-focus-id";

// DomFocusRelay binds a FocusRelay to elements marked with data-focus-id and
// moves real DOM focus while keeping the virtual decision engine as the
// single source of truth.
export class DomFocusRelay {
  constructor(document, { initialFocusId, clock } = {}) {
    this.document = document;
    this.announcer = new DomAnnouncer(document);
    this.relay = new FocusRelay({
      announcer: this.announcer,
      focusSink: { setFocus: (id) => this.focusElement(id) },
      initialFocusId,
      clock,
    });
  }

  beginRun(runId) {
    return this.relay.beginRun(runId);
  }

  apply(step) {
    const decision = this.relay.apply(step);
    return decision;
  }

  queueUpdate(step) {
    return this.relay.queueUpdate(step);
  }

  flushBatch() {
    const decision = this.relay.flushBatch();
    if (decision) {
      this.focusElement(decision.focusId);
    }
    return decision;
  }

  focusElement(controlId) {
    const element = this.resolveElement(controlId);
    if (!element) {
      // Never fall back to document.body (the page top); announce instead.
      this.announcer.announce(`目标控件 ${controlId} 已不存在，无法移动焦点`, {
        politeness: "assertive",
      });
      return false;
    }
    if (typeof element.focus === "function") {
      element.focus({ preventScroll: false });
    }
    return true;
  }

  resolveElement(controlId) {
    return this.document.querySelector(`[${FOCUS_ID_ATTRIBUTE}="${cssEscape(controlId)}"]`);
  }

  get metrics() {
    return this.relay.metrics;
  }
}

function cssEscape(value) {
  if (typeof CSS !== "undefined" && CSS.escape) {
    return CSS.escape(value);
  }
  return value.replace(/(["\\])/g, "\\$1");
}
