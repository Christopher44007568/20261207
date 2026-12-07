const fallbackBudgetMs = 8;

export function createIdleCompatibility(scope = globalThis, options = {}) {
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimeout ?? ((fn, delay) => scope.setTimeout(fn, delay));
  const clearTimer = options.clearTimeout ?? ((id) => scope.clearTimeout(id));
  const nativeRequest = typeof scope.requestIdleCallback === "function"
    ? scope.requestIdleCallback.bind(scope)
    : null;
  const nativeCancel = typeof scope.cancelIdleCallback === "function"
    ? scope.cancelIdleCallback.bind(scope)
    : null;
  let nextFallbackId = 1;
  const fallbackIds = new Map();

  return {
    mode: nativeRequest ? "requestIdleCallback" : "setTimeout",

    request(callback, { timeout = 1200 } = {}) {
      if (nativeRequest) {
        const id = nativeRequest((deadline) => callback(deadline), { timeout });
        return {
          mode: "requestIdleCallback",
          id,
          cancel() {
            if (nativeCancel) {
              nativeCancel(id);
            }
          },
        };
      }

      const id = nextFallbackId++;
      const startedAt = now();
      const timer = setTimer(() => {
        fallbackIds.delete(id);
        const elapsed = Math.max(0, now() - startedAt);
        const didTimeout = timeout > 0 && elapsed >= timeout;
        callback({
          didTimeout,
          timeRemaining: () => Math.max(0, fallbackBudgetMs - elapsed),
        });
      }, 0);
      fallbackIds.set(id, timer);
      return {
        mode: "setTimeout",
        id,
        cancel() {
          const activeTimer = fallbackIds.get(id);
          if (activeTimer !== undefined) {
            clearTimer(activeTimer);
            fallbackIds.delete(id);
          }
        },
      };
    },
  };
}

export function requestIdleCallbackCompat(callback, options = {}, scope = globalThis) {
  return createIdleCompatibility(scope).request(callback, options);
}
