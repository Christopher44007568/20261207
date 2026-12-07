import test from 'node:test';
import assert from 'node:assert/strict';

import { StageGuard, HistoryStore } from '../web/js/guard.js';
import { memoryStorage } from './helpers/fixtures.js';

test('tokens are monotonic and tagged with the epoch', () => {
  const guard = new StageGuard();
  const t1 = guard.begin('grid');
  const t2 = guard.begin('grid');
  assert.equal(t1.id, 1);
  assert.equal(t2.id, 2);
  assert.equal(t1.epoch, 0);
  assert.equal(guard.classify(t2).apply, true);
  // An older in-flight token stays valid until a newer response is accepted.
  assert.equal(guard.classify(t1).apply, true);
  guard.markAccepted(t2);
  assert.equal(guard.classify(t1).reason, 'stale');
});

test('epoch invalidation rejects every previous-generation token', () => {
  const guard = new StageGuard();
  const old = guard.begin('grid');
  guard.markAccepted(old);
  guard.invalidate('source-removed');
  assert.equal(guard.epoch, 1);
  assert.equal(guard.isStale(old), true);
  assert.equal(guard.classify(old).reason, 'stale');
  const next = guard.begin('grid');
  assert.equal(next.epoch, 1);
  assert.equal(guard.classify(next).apply, true);
});

test('completed confirmation locks older/equal tokens from overwriting', () => {
  const guard = new StageGuard();
  const token = guard.begin('grid');
  guard.markAccepted(token);
  const confirmation = guard.markConfirmed(token, { selectedId: 'evt-02' });
  assert.equal(confirmation.tokenId, token.id);
  assert.equal(guard.confirmed, true);
  assert.equal(guard.classify(token).reason, 'late-after-confirm');

  // A genuinely newer request (explicit reload after confirmation) may apply.
  const newer = guard.begin('grid');
  assert.equal(guard.classify(newer).apply, true);

  guard.clearConfirmation();
  assert.equal(guard.classify(token).apply, true);
});

test('missing token is rejected', () => {
  const guard = new StageGuard();
  assert.equal(guard.classify(null).reason, 'missing-token');
});

test('HistoryStore prepends records and persists through storage', () => {
  const storage = memoryStorage();
  const history = new HistoryStore(storage, 'test-history');
  history.add({ kind: 'response-archived', reason: 'source-removed', eventCount: 15 });
  history.add({ kind: 'response-rejected', reason: 'late-after-confirm' });
  const items = history.list();
  assert.equal(items.length, 2);
  assert.equal(items[0].kind, 'response-rejected'); // newest first
  assert.ok(items[0].id);

  const reopened = new HistoryStore(storage, 'test-history');
  assert.equal(reopened.list().length, 2);
  assert.equal(reopened.list()[1].reason, 'source-removed');
});
