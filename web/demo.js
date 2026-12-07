import { PhaseCoordinator, ComplexPhaseCoordinator, DomTarget } from '../src/index.js';

const $ = (id) => document.getElementById(id);
const statusLine = $('status-line');
const checkpointList = $('checkpoint-list');

function setStatus(text) {
  statusLine.textContent = text;
}

const targetA = new DomTarget($('card-a'));
const targetB = new DomTarget($('card-b'));
const targets = [targetA, targetB];

const coordinator = new PhaseCoordinator();
let activeRun = null;

function renderCheckpoints() {
  checkpointList.innerHTML = '';
  for (const checkpoint of coordinator.checkpoints) {
    const item = document.createElement('li');
    const states = checkpoint.elements
      .map((el) => `${el.targetId}=${el.businessState}`)
      .join('，');
    item.innerHTML = `<strong>${checkpoint.id}</strong> <span class="meta">(${
      checkpoint.afterPhase ?? '初始'
    })</span>：${states}`;
    checkpointList.appendChild(item);
  }
}

coordinator.on('checkpoint', renderCheckpoints);
coordinator.on('interrupted', (event) => {
  setStatus(`已在 ${event.phase} 阶段中断，回退到 ${event.checkpointId}，视觉与业务状态一致。`);
  renderCheckpoints();
});
coordinator.on('canceled', (event) => {
  setStatus(`动画已取消（${event.reason}），计时器与内联样式已释放，回退到 ${event.checkpointId}。`);
  renderCheckpoints();
});
coordinator.on('complete', () => {
  setStatus('全部阶段完成，元素处于最终可操作状态。');
});

function buildConfig() {
  return {
    targets,
    reducedMotion: $('reduced-motion').checked,
    phases: {
      enter: { delayMs: 600 },
      wait: { delayMs: 1800 },
      exit: { delayMs: 500 },
    },
  };
}

$('btn-start').addEventListener('click', () => {
  if (coordinator.isRunning) {
    setStatus('动画进行中，请先中断或取消。');
    return;
  }
  checkpointList.innerHTML = '';
  activeRun = coordinator.start(buildConfig());
  setStatus('协调动画已启动…');
  activeRun.then((result) => {
    if (result.status === 'complete') renderCheckpoints();
  });
});

$('btn-interrupt').addEventListener('click', () => {
  const runId = coordinator.interrupt('demo-interrupt');
  if (runId === null) setStatus('当前没有进行中的动画。');
});

$('btn-cancel').addEventListener('click', () => {
  const runId = coordinator.cancel('demo-cancel');
  if (runId === null) setStatus('当前没有进行中的动画。');
});

$('btn-replay').addEventListener('click', async () => {
  try {
    const result = await coordinator.replay(['card-a']);
    setStatus(`重放完成，仅恢复卡片 A（状态：${result.status}）。`);
  } catch (error) {
    setStatus(error.message);
  }
});

const complex = new ComplexPhaseCoordinator();
const complexOutput = $('complex-output');
let contextIndex = 0;

function renderComplex() {
  complexOutput.textContent = JSON.stringify(
    {
      version: complex.version,
      context: complex.context,
      changeLog: complex.changeLog,
      lateResults: complex.lateResults,
      conflicts: complex.conflicts,
    },
    null,
    2,
  );
}

$('btn-context').addEventListener('click', () => {
  contextIndex += 1;
  complex.switchContext(
    {
      objectId: `object-${contextIndex}`,
      conditions: { tier: contextIndex % 2 === 0 ? 'vip' : 'standard' },
    },
    buildConfig(),
  );
  renderComplex();
});

$('btn-late').addEventListener('click', () => {
  if (!complex.context) {
    setStatus('请先切换一次对象以建立上下文。');
    return;
  }
  complex.submitResult({
    key: 'inventory',
    source: 'stale-worker',
    version: complex.version - 1,
    payload: { count: 1 },
  });
  renderComplex();
});

$('btn-conflict').addEventListener('click', () => {
  if (!complex.context) {
    setStatus('请先切换一次对象以建立上下文。');
    return;
  }
  complex.submitResult({
    key: 'inventory',
    source: 'warehouse',
    version: complex.version,
    payload: { count: 8 },
  });
  complex.submitResult({
    key: 'inventory',
    source: 'storefront',
    version: complex.version,
    payload: { count: 0 },
  });
  renderComplex();
});

async function loadSamples() {
  const container = $('sample-list');
  try {
    const response = await fetch('/api/samples');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const samples = await response.json();
    container.innerHTML = '';
    for (const sample of samples) {
      const node = document.createElement('div');
      node.className = 'sample';
      node.innerHTML = `<strong>${sample.id}</strong>：${sample.title}<br /><span class="status">${
        sample.description
      }</span><br /><span class="status">中断阶段：${sample.interruptAfter} ｜ 回退检查点：${
        sample.rollbackCheckpoint
      }</span>`;
      container.appendChild(node);
    }
  } catch {
    container.textContent =
      '无法连接 Go 样例服务。请运行 `go run ./cmd/phase-server -web web` 后刷新；服务本身不保存任何动画草稿。';
  }
}

loadSamples();
renderComplex();
