import test from "node:test";
import assert from "node:assert/strict";

import { createRequestId, fetchFeed } from "../internal/server/web/js/api.js";

function response(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    async json() {
      return payload;
    },
  };
}

function envelope(overrides = {}) {
  return {
    requestId: "req-1",
    sequence: 1,
    target: "following",
    nextCursor: "8",
    items: [],
    ...overrides,
  };
}

test("createRequestId requires a known target", () => {
  assert.match(createRequestId("following"), /^following:/);
  assert.throws(() => createRequestId(""), /target is required/);
  assert.throws(() => createRequestId("unknown"), /unknown target/);
});

test("fetchFeed sends request identity and validates the envelope", async () => {
  let seenUrl = "";
  const payload = await fetchFeed({
    target: "nearby",
    requestId: "req-nearby",
    cursor: "12",
    limit: 6,
    fetchImpl: async (url) => {
      seenUrl = url;
      return response(envelope({
        requestId: "req-nearby",
        target: "nearby",
        sequence: 7,
      }));
    },
  });

  assert.equal(seenUrl, "/api/feed?target=nearby&request_id=req-nearby&limit=6&cursor=12");
  assert.equal(payload.requestId, "req-nearby");
  assert.equal(payload.target, "nearby");
  assert.equal(payload.sequence, 7);
});

test("fetchFeed rejects a response that loses the original request identity", async () => {
  await assert.rejects(fetchFeed({
    target: "following",
    requestId: "req-a",
    fetchImpl: async () => response(envelope({ requestId: "req-b" })),
  }), /identity mismatch/);
});

test("fetchFeed rejects missing prerequisites and malformed responses", async () => {
  await assert.rejects(fetchFeed({ target: "following" }), /required/);
  await assert.rejects(fetchFeed({
    target: "following",
    requestId: "req-x",
    fetchImpl: async () => response(envelope({ requestId: "req-x", target: "nearby" })),
  }), /target mismatch/);
  await assert.rejects(fetchFeed({
    target: "following",
    requestId: "req-x",
    fetchImpl: async () => response(envelope({ requestId: "req-x", sequence: undefined })),
  }), /sequence is missing/);
  await assert.rejects(fetchFeed({
    target: "following",
    requestId: "req-x",
    fetchImpl: async () => response({ error: "bad" }, { ok: false, status: 400 }),
  }), /bad/);
});
