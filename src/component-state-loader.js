import { ComponentStateError } from "./component-state.js";

let requestCounter = 0;

function defaultRequestId() {
  requestCounter += 1;
  return `state-${Date.now()}-${requestCounter}`;
}

function snapshotVersion(snapshot) {
  return snapshot?.componentVersion ?? snapshot?.version;
}

function requestUrl(baseUrl, version, requestId, delayMs) {
  const url = new URL("/api/component-state", baseUrl);
  url.searchParams.set("version", String(version));
  url.searchParams.set("requestId", requestId);
  url.searchParams.set("delayMs", String(delayMs));
  return url.toString();
}

export class ComponentStateLoader {
  #store;
  #baseUrl;
  #fetch;
  #requests = new Map();
  #latestSequence = 0;

  constructor({ store, baseUrl = "", fetchImpl = globalThis.fetch } = {}) {
    if (!store) {
      throw new TypeError("ComponentStateLoader requires a store");
    }
    if (typeof fetchImpl !== "function") {
      throw new TypeError("ComponentStateLoader requires fetch");
    }
    this.#store = store;
    this.#baseUrl = baseUrl;
    this.#fetch = fetchImpl;
  }

  get activeRequestIds() {
    return [...this.#requests.keys()];
  }

  async loadVersion(
    version,
    { delayMs = 0, requestId = defaultRequestId(), signal } = {},
  ) {
    if (!Number.isInteger(version) || version < 1) {
      throw new ComponentStateError(
        "requested-version-invalid",
        "Requested component version is invalid",
      );
    }
    if (this.#requests.has(requestId)) {
      throw new ComponentStateError(
        "request-id-duplicate",
        `Request "${requestId}" is already in flight`,
      );
    }

    const sequence = ++this.#latestSequence;
    const controller = new AbortController();
    const combinedSignal =
      signal && typeof AbortSignal.any === "function"
        ? AbortSignal.any([controller.signal, signal])
        : controller.signal;
    const request = { controller, sequence };
    const previousSnapshot = this.#store.serialize();
    this.#requests.set(requestId, request);

    try {
      const response = await this.#fetch(
        requestUrl(this.#baseUrl, version, requestId, delayMs),
        { method: "GET", signal: combinedSignal },
      );
      if (!response.ok) {
        throw new ComponentStateError(
          "response-not-ok",
          `Component state request failed with HTTP ${response.status}`,
          { status: response.status, requestId },
        );
      }
      const body = await response.json();
      if (sequence !== this.#latestSequence) {
        return {
          status: "ignored-late",
          requestId,
          previousSnapshot,
        };
      }
      if (
        body.requestedVersion !== undefined &&
        Number(body.requestedVersion) !== version
      ) {
        throw new ComponentStateError(
          "response-version-mismatch",
          "Backend returned data for a different version",
          {
            requestedVersion: version,
            responseVersion: body.requestedVersion,
          },
        );
      }
      if (
        body.snapshot &&
        snapshotVersion(body.snapshot) !== undefined &&
        Number(snapshotVersion(body.snapshot)) !== version
      ) {
        throw new ComponentStateError(
          "response-snapshot-version-mismatch",
          "Backend snapshot does not match the requested version",
          {
            requestedVersion: version,
            snapshotVersion: snapshotVersion(body.snapshot),
          },
        );
      }
      if (!body.snapshot || typeof body.snapshot !== "object") {
        throw new ComponentStateError(
          "response-snapshot-missing",
          "Backend response is missing a component snapshot",
        );
      }

      const restored = this.#store.restore(body.snapshot);
      return {
        status: "applied",
        requestId,
        snapshot: restored.snapshot,
        previousSnapshot,
        data: Array.isArray(body.data) ? body.data : [],
        warnings: restored.warnings,
      };
    } catch (error) {
      if (error?.name === "AbortError" || controller.signal.aborted) {
        return {
          status: "cancelled",
          requestId,
          previousSnapshot,
        };
      }
      if (sequence !== this.#latestSequence) {
        return {
          status: "ignored-late",
          requestId,
          previousSnapshot,
          error,
        };
      }
      throw error;
    } finally {
      if (this.#requests.get(requestId) === request) {
        this.#requests.delete(requestId);
      }
    }
  }

  cancel(requestId) {
    const request = this.#requests.get(requestId);
    if (!request) {
      return false;
    }
    request.controller.abort();
    this.#requests.delete(requestId);
    this.#notifyBackendCancellation(requestId);
    return true;
  }

  cancelAll() {
    const ids = [...this.#requests.keys()];
    for (const id of ids) {
      this.cancel(id);
    }
    return ids;
  }

  #notifyBackendCancellation(requestId) {
    const cancelUrl = new URL(
      `/api/component-state/${encodeURIComponent(requestId)}/cancel`,
      this.#baseUrl,
    );
    this.#fetch(cancelUrl.toString(), { method: "POST" }).catch(() => {});
  }
}
