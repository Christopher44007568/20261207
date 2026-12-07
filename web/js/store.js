// Shared store feeding both synchronized views. The Go manager is the
// source of truth; this module polls/SSEs one snapshot and fans it out to
// every subscriber so the queue and history views never diverge.

export class ManagerStore extends EventTarget {
  constructor(baseUrl = '') {
    super();
    this.baseUrl = baseUrl;
    this.snapshot = null;
    this.eventSource = null;
  }

  async fetchSnapshot() {
    const response = await fetch(`${this.baseUrl}/api/snapshot`);
    this.snapshot = await response.json();
    this.emit();
    return this.snapshot;
  }

  connect() {
    if (typeof EventSource === 'undefined') {
      this.pollTimer = setInterval(() => this.fetchSnapshot().catch(() => {}), 2000);
      return;
    }
    this.eventSource = new EventSource(`${this.baseUrl}/api/stream`);
    this.eventSource.addEventListener('snapshot', (event) => {
      const incoming = JSON.parse(event.data);
      if (!this.snapshot || incoming.revision >= this.snapshot.revision) {
        this.snapshot = incoming;
        this.emit();
      }
    });
  }

  emit() {
    this.dispatchEvent(new CustomEvent('snapshot', { detail: this.snapshot }));
  }

  async simulate(n = 4) {
    const response = await fetch(`${this.baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ n }),
    });
    return response.json();
  }

  async submitEntries(entries) {
    const response = await fetch(`${this.baseUrl}/api/entries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entries),
    });
    return response.json();
  }

  async replay(original) {
    const response = await fetch(`${this.baseUrl}/api/replay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(original),
    });
    return response.json();
  }

  async resolveRepair(entryId) {
    const response = await fetch(`${this.baseUrl}/api/repair/${encodeURIComponent(entryId)}`, {
      method: 'POST',
    });
    this.snapshot = await response.json();
    this.emit();
    return this.snapshot;
  }
}
