import { STATUS } from "./definitions.js";
import { PageIdentityError } from "./capability-store.js";

const DEFAULT_POLL_MS = 250;

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(new DOMException("Simulation polling canceled", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class PermissionSimulatorClient {
  #simulationByCapability = new Map();

  constructor(baseURL = "") {
    this.baseURL = baseURL;
  }

  async health() {
    const response = await fetch(`${this.baseURL}/api/health`, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`Simulator health failed: ${response.status}`);
    return response.json();
  }

  async request(capabilityId, context, outcome, delayMs = 1400) {
    const started = await this.#fetchJSON("/api/simulations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: context.signal,
      body: JSON.stringify({
        pageId: context.pageId,
        pageUrl: context.pageIdentity.href,
        capability: capabilityId,
        outcome,
        delayMs,
      }),
    });
    const simulation = started.simulation;
    if (!simulation?.id) throw new Error("Simulator did not return a simulation id");
    if (simulation.pageId !== context.pageId) {
      throw new PageIdentityError(context.pageId);
    }
    this.#simulationByCapability.set(capabilityId, simulation.id);

    while (true) {
      if (context.signal?.aborted || !context.isCurrent()) {
        throw new DOMException("Simulation request is stale", "AbortError");
      }
      const current = await this.#fetchJSON(`/api/simulations/${simulation.id}`, {
        signal: context.signal,
      });
      if (current.completed) {
        this.#simulationByCapability.delete(capabilityId);
        return normalizeSimulation(current);
      }
      await sleep(started.pollAfterMs || DEFAULT_POLL_MS, context.signal);
    }
  }

  async cancel(capabilityId) {
    const simulationId = this.#simulationByCapability.get(capabilityId);
    if (!simulationId) return;
    this.#simulationByCapability.delete(capabilityId);
    try {
      await fetch(`${this.baseURL}/api/simulations/${simulationId}`, {
        method: "DELETE",
        headers: { Accept: "application/json" },
      });
    } catch {
      // Cancellation is best effort; the page-side transaction is already closed.
    }
  }

  async failureBranches(capabilityId) {
    return this.#fetchJSON(
      `/api/failure-branches?capability=${encodeURIComponent(capabilityId)}`,
    );
  }

  async #fetchJSON(path, options = {}) {
    const response = await fetch(`${this.baseURL}${path}`, {
      ...options,
      headers: { Accept: "application/json", ...(options.headers || {}) },
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(payload?.error?.message || `Simulator returned ${response.status}`);
    }
    return payload;
  }
}

function normalizeSimulation(simulation) {
  if (simulation.status === STATUS.AVAILABLE) {
    return {
      status: STATUS.AVAILABLE,
      reason: simulation.reason || "模拟器确认授权",
      payload: simulation,
    };
  }
  if (simulation.status === STATUS.DENIED) {
    return {
      status: STATUS.DENIED,
      reason: simulation.reason || "模拟器返回拒绝",
      payload: simulation,
    };
  }
  return {
    status: STATUS.PENDING,
    timedOut: true,
    reason: simulation.reason || "模拟器返回超时",
    diagnostic: simulation.failureBranches || [],
    payload: simulation,
  };
}

export class HybridCapabilityAdapter {
  constructor(nativeAdapter, simulatorClient) {
    this.native = nativeAdapter;
    this.simulator = simulatorClient;
    this.outcome = null;
    this.delayMs = 1400;
  }

  setSimulation(outcome, delayMs = 1400) {
    this.outcome = outcome || null;
    this.delayMs = delayMs;
  }

  detectCapability(capabilityId, context) {
    return this.native.detectCapability(capabilityId, context);
  }

  requestCapability(capabilityId, context) {
    if (this.outcome) {
      return this.simulator.request(capabilityId, context, this.outcome, this.delayMs);
    }
    return this.native.requestCapability(capabilityId, context);
  }

  observe(store, scope) {
    this.native.observe(store, scope);
  }

  cancelCapability(capabilityId, context) {
    const nativeCancel = this.native.cancelCapability?.(capabilityId, context);
    const simulatedCancel = this.simulator.cancel(capabilityId, context);
    return Promise.allSettled([nativeCancel, simulatedCancel]);
  }
}
