import test from "node:test";
import assert from "node:assert/strict";

import { buildResultQuery, fetchSortResult } from "../../web/js/api.js";

test("query keeps empty selections explicit and includes focus", () => {
  const query = buildResultQuery({
    sort: "title",
    direction: "desc",
    filter: "selected",
    search: "screen reader",
    focus: "a11y-03",
    selected: [],
  });
  assert.match(query, /selected=/);
  assert.match(query, /focus=a11y-03/);
  assert.match(query, /search=screen\+reader/);
});

test("client retains response timing from the Go header", async () => {
  const payload = {
    sampleToken: "abc",
    results: [],
    responseTimeMs: 0,
  };
  const response = {
    ok: true,
    headers: {
      get(name) {
        return name === "X-Response-Time-Ms" ? "12.345" : null;
      },
    },
    async json() {
      return payload;
    },
  };
  const result = await fetchSortResult(
    { sort: "manual", selected: [] },
    { fetchImpl: async () => response },
  );
  assert.equal(result.responseTimeMs, 12.345);
});
