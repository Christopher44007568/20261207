import test from 'node:test';
import assert from 'node:assert/strict';

import { decodeImageSource } from '../server/web/js/decode-engine.js';
import { ResourceBag } from '../server/web/js/resources.js';
import { Stage } from '../server/web/js/task-model.js';
import {
  FakeImageDecoder,
  FakeFrame,
  makePlatform,
} from './mock-platform.js';

function urlApi() {
  return {
    createObjectURL: () => 'blob:engine',
    revokeObjectURL: () => {},
  };
}

test('引擎成功路径记录引擎、尺寸并生成预览地址', async () => {
  FakeImageDecoder.reset();
  const platform = makePlatform();
  const bag = new ResourceBag(platform.URL);
  const stages = [];

  const result = await decodeImageSource(
    platform,
    { url: '/images/a.png' },
    '128',
    bag,
    new AbortController().signal,
    (stage) => stages.push(stage),
  );

  assert.equal(result.engine, 'webcodecs');
  assert.equal(result.naturalWidth, 400);
  assert.equal(result.outputWidth, 128);
  assert.equal(result.previewUrl, platform.URL.created[0].url);
  assert.deepEqual(stages[0], Stage.FETCHING);
  assert.ok(stages.includes(Stage.WEBCODECS));

  // 中间 ImageDecoder / VideoFrame 必须已关闭，最终位图仍由资源袋持有。
  assert.ok(FakeImageDecoder.instances.every((decoder) => decoder.closed));
  assert.equal(result.bitmap.closed, false);

  bag.release();
  assert.equal(result.bitmap.closed, true);
  assert.equal(platform.URL.revoked.length, platform.URL.created.length);
});

test('已中止的信号让引擎直接抛出取消错误且不分配资源', async () => {
  FakeImageDecoder.reset();
  const platform = makePlatform();
  const bag = new ResourceBag(platform.URL);
  const controller = new AbortController();
  controller.abort(new Error('任务已取消'));

  await assert.rejects(
    () =>
      decodeImageSource(
        platform,
        { url: '/images/a.png' },
        'native',
        bag,
        controller.signal,
        () => {},
      ),
    /任务已取消/,
  );
  assert.equal(platform.URL.created.length, 0);
});

test('无 WebCodecs 时走原生 createImageBitmap 路径', async () => {
  const platform = makePlatform({ ImageDecoder: null });
  const bag = new ResourceBag(platform.URL);
  const stages = [];

  const result = await decodeImageSource(
    platform,
    { url: '/images/a.png' },
    'native',
    bag,
    new AbortController().signal,
    (stage) => stages.push(stage),
  );

  assert.equal(result.engine, 'native');
  assert.ok(stages.includes(Stage.NATIVE));
  assert.ok(!stages.includes(Stage.WEBCODECS));
  assert.ok(result.bitmap instanceof FakeFrame || result.bitmap.width === 400);
});
