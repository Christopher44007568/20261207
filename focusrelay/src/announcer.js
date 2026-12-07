// Announcer abstracts an aria-live region so every focus change explains why
// it happened. VirtualAnnouncer is used in tests and non-DOM runtimes.

export class VirtualAnnouncer {
  constructor() {
    this.messages = [];
  }

  announce(message, options = {}) {
    this.messages.push({
      text: message,
      politeness: options.politeness ?? "polite",
      at: this.messages.length,
    });
  }

  get lastMessage() {
    return this.messages[this.messages.length - 1]?.text;
  }

  clear() {
    this.messages.length = 0;
  }
}

export class DomAnnouncer {
  constructor(document, { politeness = "polite", label = "焦点接力播报" } = {}) {
    this.document = document;
    this.liveRegion = document.createElement("div");
    this.liveRegion.setAttribute("role", "status");
    this.liveRegion.setAttribute("aria-live", politeness);
    this.liveRegion.setAttribute("aria-atomic", "true");
    this.liveRegion.setAttribute("data-focus-relay", "announcer");
    this.liveRegion.setAttribute("aria-label", label);
    Object.assign(this.liveRegion.style, {
      position: "absolute",
      width: "1px",
      height: "1px",
      padding: "0",
      margin: "-1px",
      overflow: "hidden",
      clip: "rect(0 0 0 0)",
      whiteSpace: "nowrap",
      border: "0",
    });
    document.body.appendChild(this.liveRegion);
  }

  announce(message, { politeness = "polite" } = {}) {
    this.liveRegion.setAttribute("aria-live", politeness);
    // Clearing first forces assistive technology to re-read repeated text.
    this.liveRegion.textContent = "";
    this.document.defaultView?.requestAnimationFrame?.(() => {
      this.liveRegion.textContent = message;
    });
    if (!this.document.defaultView?.requestAnimationFrame) {
      this.liveRegion.textContent = message;
    }
  }
}
