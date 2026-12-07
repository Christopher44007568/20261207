import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNdjsonParser } from '../src/ndjson.js';

test('NDJSON 解析器处理任意分包与跨行', () => {
  const lines = [];
  const push = createNdjsonParser((line) => lines.push(line));
  const payload = JSON.stringify({ type: 'a', n: 1 }) + '\n'
    + JSON.stringify({ type: 'b', n: 2 }) + '\n';
  for (let i = 0; i < payload.length; i += 3) {
    push(payload.slice(i, i + 3));
  }
  push('');
  assert.deepEqual(lines, [
    { type: 'a', n: 1 },
    { type: 'b', n: 2 },
  ]);
});

test('NDJSON 解析器在最后一行无换行时也能输出', () => {
  const lines = [];
  const push = createNdjsonParser((line) => lines.push(line));
  push(JSON.stringify({ type: 'tail' }));
  assert.equal(lines.length, 0); // 尚无换行
  push('\n');
  assert.deepEqual(lines, [{ type: 'tail' }]);
});
