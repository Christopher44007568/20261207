// Minimal aria-live announcer with dedupe and an assertive channel.
export class Announcer {
  constructor(element) {
    this.element = element;
    this.timer = null;
    this.last = "";
  }

  announce(message, { assertive = false, dedupeMs = 400 } = {}) {
    if (!this.element) return;
    const key = `${assertive ? "assert" : "polite"}:${message}`;
    const now = Date.now();
    if (key === this.last && now - this.lastAt < dedupeMs) return;
    this.last = key;
    this.lastAt = now;
    this.element.setAttribute("aria-live", assertive ? "assertive" : "polite");
    this.element.textContent = "";
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.element.textContent = message;
    }, 30);
  }
}

export function announce(message, opts) {
  const el = document.getElementById("announcer");
  if (!el) return;
  if (!globalThis.__foAnnouncer) globalThis.__foAnnouncer = new Announcer(el);
  globalThis.__foAnnouncer.announce(message, opts);
}
