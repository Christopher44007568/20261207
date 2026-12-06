// SessionController prevents stale async work from mutating current editor
// state. Each begin() call invalidates every earlier session; callbacks from
// old sessions are dropped instead of overwriting the current theme part view.
export class SessionController {
  #current = 0;

  begin() {
    this.#current += 1;
    const id = this.#current;
    return {
      id,
      isCurrent: () => id === this.#current,
    };
  }

  get currentId() {
    return this.#current;
  }
}

// Cancellable JSON request. A caller-supplied AbortController gives every
// request independent cancellation; when omitted, a private one is created.
// The envelope is only treated as success when ok === true.
export async function requestJSON(url, options = {}) {
  const controller = options.controller ?? new AbortController();
  const { signal } = controller;
  const init = {
    method: options.method ?? 'GET',
    headers: { 'Content-Type': 'application/json' },
    signal,
  };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);

  try {
    const res = await fetch(url, init);
    const envelope = await res.json();
    return { controller, envelope, cancelled: false };
  } catch (err) {
    if (err.name === 'AbortError') {
      return {
        controller,
        cancelled: true,
        envelope: {
          ok: false,
          cancelled: true,
          error: 'cancelled',
          message: 'request cancelled before completion',
        },
      };
    }
    throw err;
  }
}

// Strict parse for imported themes. A thrown error lets the caller keep the
// old theme instead of partially applying an unreadable document.
export function parseImport(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== 'object' || typeof parsed.name !== 'string') {
    throw new Error('import document must be an object containing a string name');
  }
  return {
    name: parsed.name,
    partStyles: parsed.partStyles ?? {},
    customProps: parsed.customProps ?? {},
  };
}
