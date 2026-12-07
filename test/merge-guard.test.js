import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MergeGuard } from '../src/core/merge-guard.js';

function makeGuard() {
  return new MergeGuard({
    initial: { title: '原始标题', query: 'SELECT 1', note: '备注' },
  });
}

test('后台合并不挤掉正在编辑的字段，并登记冲突', () => {
  const guard = makeGuard();
  guard.localEdit('query', 'SELECT * FROM editing');

  const { merged, conflicts } = guard.backgroundMerge({
    title: '后台新标题',
    query: 'SELECT * FROM remote',
  });

  assert.equal(merged.query, 'SELECT * FROM editing', '编辑中内容必须保留');
  assert.equal(merged.title, '后台新标题', '未编辑字段正常合并');
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].field, 'query');
  assert.equal(conflicts[0].resolution, 'kept-local');
});

test('无编辑时后台合并直接生效，不产生冲突', () => {
  const guard = makeGuard();
  const { conflicts } = guard.backgroundMerge({ note: '后台备注' });
  assert.equal(conflicts.length, 0);
  assert.equal(guard.doc.note, '后台备注');
});

test('提交后 dirty 清除，后续同字段后台合并不再被挡', () => {
  const guard = makeGuard();
  guard.localEdit('query', '本地保存值');
  guard.localCommit();
  const { conflicts } = guard.backgroundMerge({ query: '后台更新值' });
  assert.equal(conflicts.length, 0);
  assert.equal(guard.doc.query, '后台更新值');
});

test('用户可显式接受后台版本解决冲突', () => {
  const guard = makeGuard();
  guard.localEdit('title', '本地标题');
  guard.backgroundMerge({ title: '后台标题' });
  assert.equal(guard.doc.title, '本地标题');
  guard.resolveWithRemote('title');
  assert.equal(guard.doc.title, '后台标题');
  assert.equal(guard.conflicts[0].resolution, 'accepted-remote');
});

test('两处同时改动不同字段互不影响', () => {
  const guard = makeGuard();
  guard.localEdit('query', '本地查询');
  const { merged, conflicts } = guard.backgroundMerge({ note: '另一处改备注' });
  assert.equal(merged.query, '本地查询');
  assert.equal(merged.note, '另一处改备注');
  assert.equal(conflicts.length, 0);
});
