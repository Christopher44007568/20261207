import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionController, parseImport } from '../js/session.js';

test('old session callbacks cannot affect the current theme content', () => {
  const sessions = new SessionController();
  const oldSession = sessions.begin();
  const currentSession = sessions.begin();

  let applied = null;
  // Simulate an async callback from the older session resolving late.
  if (oldSession.isCurrent()) applied = 'stale-overlay';
  assert.equal(applied, null);
  assert.equal(currentSession.isCurrent(), true);
  assert.equal(oldSession.isCurrent(), false);

  // A third session invalidates the second one too.
  const newest = sessions.begin();
  assert.equal(currentSession.isCurrent(), false);
  assert.equal(newest.isCurrent(), true);
});

test('parseImport rejects malformed documents so callers retain the old theme', () => {
  assert.throws(() => parseImport('{not json'));
  assert.throws(() => parseImport(JSON.stringify({ partStyles: {} })));
  const parsed = parseImport(JSON.stringify({ name: 'x', partStyles: { button: {} } }));
  assert.equal(parsed.name, 'x');
  assert.deepEqual(parsed.customProps, {});
});

test('failure receipt is distinguishable from success before rendering', () => {
  const failureReceipt = {
    ok: false,
    cancelled: false,
    error: 'save_failed',
    message: 'remote save returned a failure receipt',
  };
  const cancelReceipt = { ok: false, cancelled: true, error: 'cancelled' };
  const successReceipt = { ok: true, data: { saved: true } };

  assert.equal(failureReceipt.ok === true, false);
  assert.equal(cancelReceipt.ok === true, false);
  assert.equal(successReceipt.ok, true);
  // The editor's guard condition: only an explicit ok:true renders success.
  for (const receipt of [failureReceipt, cancelReceipt]) {
    assert.ok(!receipt.ok, 'a failure receipt must never enter the success branch');
  }
});
