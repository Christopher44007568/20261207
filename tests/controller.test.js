import test from 'node:test';
import assert from 'node:assert/strict';

import { DecodeController } from '../server/web/js/decode-controller.js';
import { Stage } from '../server/web/js/task-model.js';
import {
  FakeImageDecoder,
  makePlatform,
  failingFetch,
  controllableFetch,
} from './mock-platform.js';

function sources(prefix, count) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    name: `${prefix} 图片 ${index}`,
    url: `/images/${prefix}-${index}.png`,
    kind: 'local-generated',
    mimeType: 'image/png',
  }));
}

function batch(id, count) {
  return { id, sources: sources(id, count) };
}

function waitForStage(controller, taskId, stage) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`等待阶段 ${stage} 超时`)), 2000);
    const onEvent = (event) => {
      if (event.detail.taskId !== taskId) {
        return;
      }
      const task = controller.getTask(taskId);
      if (task.stage === stage) {
        clearTimeout(timer);
        controller.removeEventListener('task', onEvent);
        resolve(task);
      }
    };
    controller.addEventListener('task', onEvent);
  });
}

function settled(controller) {
  return new Promise((resolve) => {
    const check = () => {
      const allDone = controller.getTasks().every((task) =>
        [Stage.SUCCEEDED, Stage.FAILED, Stage.CANCELED].includes(task.stage));
      if (allDone) {
        resolve();
      } else {
        setTimeout(check, 5);
      }
    };
    check();
  });
}

test('批次切换后旧批次在途结果不会混入新批次', async () => {
  FakeImageDecoder.reset();
  const controlled = controllableFetch();
  const platform = makePlatform({ fetch: controlled.fetchImpl });
  const controller = new DecodeController(platform, { concurrency: 1 });

  controller.loadBatch(batch('alpha', 2));
  const oldTask = controller.getTask('alpha-0');
  assert.ok([Stage.PENDING, Stage.FETCHING].includes(oldTask.stage));

  // 在首个任务仍在 fetch 时切到新批次。
  controller.loadBatch(batch('beta', 1));
  assert.equal(controller.getTasks().length, 1);
  assert.equal(controller.getTasks()[0].id, 'beta-0');

  // 旧批次的 fetch 稍后才返回，其结果必须被丢弃。
  controlled.succeed(0); // 旧批次 fetch，结果应被丢弃
  controlled.succeed(1); // 新批次 fetch，应正常完成
  await waitForStage(controller, 'beta-0', Stage.SUCCEEDED);

  const betaTask = controller.getTask('beta-0');
  assert.equal(betaTask.stage, Stage.SUCCEEDED);
  assert.equal(betaTask.batchId, 'beta');
  assert.equal(controller.getTask('alpha-0'), null);
});

test('取消中的任务进入已取消阶段并回收资源', async () => {
  FakeImageDecoder.reset();
  const controlled = controllableFetch();
  const platform = makePlatform({ fetch: controlled.fetchImpl });
  const controller = new DecodeController(platform, { concurrency: 1 });

  controller.loadBatch(batch('alpha', 1));
  assert.ok([Stage.PENDING, Stage.FETCHING].includes(controller.getTask('alpha-0').stage));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(controller.getTask('alpha-0').stage, Stage.FETCHING);
  controller.cancel('alpha-0');

  const task = await waitForStage(controller, 'alpha-0', Stage.CANCELED);
  assert.equal(task.previewUrl, null);
  assert.match(task.errorMessage, /取消|aborted/);

  // 资源袋已释放：没有遗留的 Object URL。
  assert.deepEqual(platform.URL.revoked.length, platform.URL.created.length);
});

test('失败任务显示失败态而非空列表，且重试只影响目标图片', async () => {
  FakeImageDecoder.reset();
  let callCount = 0;
  const fetchImpl = async (sourceOrUrl) => {
    const url = typeof sourceOrUrl === 'string' ? sourceOrUrl : sourceOrUrl.url;
    callCount += 1;
    if (url.includes('broken')) {
      return failingFetch(500)();
    }
    return { ok: true, status: 200, blob: async () => ({ type: 'image/png', size: 3, arrayBuffer: async () => new Uint8Array([1, 2]).buffer }) };
  };
  const platform = makePlatform({ fetch: fetchImpl });
  const controller = new DecodeController(platform, { concurrency: 3 });

  const mixed = {
    id: 'alpha',
    sources: [
      { id: 'ok', name: '正常', url: '/images/ok.png', kind: 'local' },
      { id: 'broken', name: '损坏', url: '/images/broken.png', kind: 'local-failing' },
    ],
  };
  controller.loadBatch(mixed);
  await settled(controller);

  const failed = controller.getTask('broken');
  const okTask = controller.getTask('ok');
  assert.equal(failed.stage, Stage.FAILED);
  assert.match(failed.errorMessage, /HTTP 500/);
  assert.equal(okTask.stage, Stage.SUCCEEDED);
  const attemptsBefore = okTask.attempts;

  // 仅重试失败项，成功项的解码次数不变。
  controller.retry('broken');
  await settled(controller);
  assert.equal(controller.getTask('broken').stage, Stage.FAILED);
  assert.equal(controller.getTask('ok').attempts, attemptsBefore);
  assert.equal(failed.attempts, 2);
});

test('释放时关闭位图并回收全部 Object URL', async () => {
  FakeImageDecoder.reset();
  const platform = makePlatform();
  const controller = new DecodeController(platform, { concurrency: 2 });
  controller.loadBatch(batch('alpha', 2));
  await settled(controller);

  const tasks = controller.getTasks();
  assert.ok(tasks.every((task) => task.stage === Stage.SUCCEEDED));
  const createdCount = platform.URL.created.length;
  assert.ok(createdCount >= 2);

  controller.dispose();
  assert.equal(platform.URL.revoked.length, createdCount);
  assert.equal(controller.getTasks().length, 0);
  assert.ok(FakeImageDecoder.instances.every((decoder) => decoder.closed));
});

test('单项更新事件只携带对应任务 id，可做行级重算', async () => {
  FakeImageDecoder.reset();
  const platform = makePlatform();
  const controller = new DecodeController(platform, { concurrency: 1 });
  const touched = [];
  controller.addEventListener('task', (event) => touched.push(event.detail.taskId));

  controller.loadBatch(batch('alpha', 2));
  await settled(controller);
  assert.ok(touched.includes('alpha-0'));
  assert.ok(touched.includes('alpha-1'));

  touched.length = 0;
  controller.setSize('alpha-0', '128');
  await settled(controller);
  assert.ok(touched.length > 0);
  assert.ok(touched.every((id) => id === 'alpha-0'));
  assert.equal(controller.getTask('alpha-1').stage, Stage.SUCCEEDED);
});

test('WebCodecs 失败时回退原生解码并记录引擎来源', async () => {
  FakeImageDecoder.reset();
  FakeImageDecoder.failDecode = true;
  const platform = makePlatform();
  const controller = new DecodeController(platform, { concurrency: 1 });
  controller.loadBatch(batch('alpha', 1));
  await settled(controller);

  const task = controller.getTask('alpha-0');
  assert.equal(task.stage, Stage.SUCCEEDED);
  assert.equal(task.engine, 'native');
});

test('取消后重试只重启目标任务并能再次成功', async () => {
  FakeImageDecoder.reset();
  const controlled = controllableFetch();
  const platform = makePlatform({ fetch: controlled.fetchImpl });
  const controller = new DecodeController(platform, { concurrency: 1 });

  controller.loadBatch(batch('alpha', 2));
  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.cancel('alpha-0');
  await waitForStage(controller, 'alpha-0', Stage.CANCELED);

  // 放行旧 fetch 后再重试：旧结果必须被丢弃，新运行独立成功。
  controlled.succeed(0);
  controller.retry('alpha-0');
  await new Promise((resolve) => setTimeout(resolve, 0));
  controlled.succeed(1);
  await waitForStage(controller, 'alpha-0', Stage.SUCCEEDED);

  const task = controller.getTask('alpha-0');
  assert.equal(task.stage, Stage.SUCCEEDED);
  assert.equal(task.attempts, 2);
  assert.ok([Stage.IDLE, Stage.PENDING].includes(controller.getTask('alpha-1').stage));
});

test('运行中更改尺寸会中止旧运行并以新尺寸重算单项', async () => {
  FakeImageDecoder.reset();
  const platform = makePlatform();
  const controller = new DecodeController(platform, { concurrency: 1 });
  controller.loadBatch(batch('alpha', 2));
  await settled(controller);

  const before = controller.getTask('alpha-0');
  assert.equal(before.outputWidth, 400);
  const otherBefore = controller.getTask('alpha-1');

  controller.setSize('alpha-0', '128');
  await settled(controller);

  const after = controller.getTask('alpha-0');
  assert.equal(after.stage, Stage.SUCCEEDED);
  assert.equal(after.sizePreset, '128');
  assert.equal(after.outputWidth, 128);
  // 另一项完全不受影响，不重新解码。
  assert.equal(controller.getTask('alpha-1').attempts, otherBefore.attempts);
});
