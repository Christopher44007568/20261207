export class OnceBinder {
  #bindings = new Map();

  bind(key, target, type, listener, options) {
    if (this.#bindings.has(key)) {
      return false;
    }
    if (!target || typeof target.addEventListener !== "function") {
      throw new TypeError(`Cannot bind "${key}" to an invalid event target`);
    }
    target.addEventListener(type, listener, options);
    this.#bindings.set(key, { target, type, listener, options });
    return true;
  }

  has(key) {
    return this.#bindings.has(key);
  }

  dispose() {
    for (const { target, type, listener, options } of this.#bindings.values()) {
      if (typeof target.removeEventListener === "function") {
        target.removeEventListener(type, listener, options);
      }
    }
    this.#bindings.clear();
  }
}
