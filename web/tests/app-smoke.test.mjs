import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire('/tmp/uitest/node_modules/');
const { JSDOM } = require('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', 'index.html'), 'utf8');

test('app boots against the Go sample API and renders feed cards', async () => {
  const dom = new JSDOM(html, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;

  const goItems = Array.from({ length: 3 }, (_, index) => ({
    id: `item-${index}`,
    title: `标题 ${index}`,
    detail: 'detail',
    owner: 'child',
    order: index,
    updatedAt: 'now',
  }));
  const requestedUrls = [];
  const fetchStub = async (url) => {
    requestedUrls.push(String(url));
    return {
    ok: true,
    status: 200,
    json: async () => ({ ok: true, owner: 'child', source: 'go-sample-api', durationMs: 0, items: goItems }),
    };
  };
  window.fetch = fetchStub;
  globalThis.fetch = fetchStub;
  window.document.elementFromPoint = () => null;

  globalThis.window = window;
  globalThis.document = window.document;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: window.navigator });

  // app.js binds on import; the dynamic import runs module top-level code.
  await import('../js/app.js');
  await new Promise((resolve) => setTimeout(resolve, 20));

  const cards = window.document.querySelectorAll('.feed-card');
  assert.equal(cards.length, 3);
  assert.match(requestedUrls[0], /^http:\/\/localhost\/api\/feed/);
  assert.match(window.document.getElementById('feed-status').textContent, /就绪/);
  assert.equal(window.document.querySelectorAll('#inner-list li').length, 18);
});
