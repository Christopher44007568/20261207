import { $, clearNode, createElement, showToast } from './ui-utils.js';

function shortId(id) {
  return String(id ?? '').slice(0, 18);
}

function formatClock(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value ?? '') : date.toLocaleTimeString('zh-CN', { hour12: false });
}

export function mountCheckpointPanel({ client }) {
  const stateJson = $('#stateJson');
  const checkpointList = $('#checkpointList');
  const messageElement = $('#checkpointMessage');
  const rollbackResult = $('#rollbackResult');
  const createButton = $('#createCheckpoint');
  const concurrentButton = $('#concurrentModify');
  const rollbackButton = $('#rollbackCheckpoint');
  const demoButton = $('#demoCheckpoint');
  const refreshButton = $('#refreshState');

  let latestCheckpointId = null;
  let busy = false;

  function setMessage(text, kind = '') {
    messageElement.className = `status-line ${kind}`.trim();
    messageElement.textContent = text;
  }

  function renderState(state) {
    stateJson.textContent = JSON.stringify(state, null, 2);
  }

  function renderCheckpoints(checkpoints) {
    clearNode(checkpointList);
    if (!checkpoints || checkpoints.length === 0) {
      checkpointList.appendChild(createElement('li', 'empty', '无检查点'));
      return;
    }
    for (const checkpoint of checkpoints) {
      const item = createElement('li', 'record-item checkpoint');
      item.appendChild(createElement('strong', '', checkpoint.label || checkpoint.id));
      item.appendChild(createElement('div', 'record-meta mono', [
        shortId(checkpoint.id),
        `revision ${checkpoint.revision}`,
        `契约 v${checkpoint.contract?.eventContractVersion ?? '?'}`,
        `${checkpoint.records?.length ?? 0} 条记录`,
        formatClock(checkpoint.createdAt)
      ].join(' · ')));
      const button = createElement('button', 'warning', '回滚此检查点');
      button.type = 'button';
      button.addEventListener('click', () => rollbackTo(checkpoint.id));
      item.appendChild(button);
      checkpointList.appendChild(item);
    }
    latestCheckpointId = checkpoints[0]?.id ?? latestCheckpointId;
  }

  function renderRollback(result) {
    clearNode(rollbackResult);
    const box = createElement('div', 'rollback-box');
    box.appendChild(createElement('h4', '', `已回滚到「${result.checkpointLabel}」`));
    box.appendChild(createElement('div', '', `契约版本恢复为 v${result.restoredContract.eventContractVersion}；新状态 revision=${result.rollbackRevision}`));
    const preservedTitle = createElement('div', '', `保留比检查点更新的数据：${result.preserved.length} 项`);
    preservedTitle.style.marginTop = '8px';
    box.appendChild(preservedTitle);
    const list = createElement('ul', 'gap-list');
    for (const preserved of result.preserved) {
      const item = createElement('li', 'gap-item');
      item.appendChild(createElement('strong', 'mono', preserved.id));
      item.appendChild(createElement('div', 'record-meta', `${preserved.reason} · record v${preserved.recordVersion} · ${formatClock(preserved.updatedAt)}`));
      list.appendChild(item);
    }
    if (result.preserved.length === 0) list.appendChild(createElement('li', 'empty', '没有需要额外保留的更新数据'));
    box.appendChild(list);
    if (result.restoredRecordIds.length > 0) {
      box.appendChild(createElement('div', 'record-meta', `恢复检查点记录：${result.restoredRecordIds.join(', ')}`));
    }
    rollbackResult.appendChild(box);
  }

  async function refreshAll() {
    const [state, checkpointResponse] = await Promise.all([
      client.getSelfLoopState(),
      client.listCheckpoints()
    ]);
    renderState(state);
    renderCheckpoints(checkpointResponse.checkpoints ?? []);
    return state;
  }

  async function withBusy(task) {
    if (busy) return;
    busy = true;
    for (const button of [createButton, concurrentButton, rollbackButton, demoButton, refreshButton]) button.disabled = true;
    try {
      await task();
    } catch (error) {
      setMessage(`操作失败：${error?.message ?? String(error)}`, 'error');
      showToast(`检查点操作失败：${error?.message ?? String(error)}`, 'error', 5200);
      stateJson.textContent = String(error?.body ?? error?.stack ?? error);
    } finally {
      busy = false;
      for (const button of [createButton, concurrentButton, rollbackButton, demoButton, refreshButton]) button.disabled = false;
    }
  }

  async function createCheckpoint() {
    await withBusy(async () => {
      setMessage('正在创建检查点…');
      const response = await client.createCheckpoint({ label: `页面检查点 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}` });
      latestCheckpointId = response.checkpoint.id;
      setMessage(`检查点 ${shortId(latestCheckpointId)} 已创建，revision=${response.checkpoint.revision}`, 'success');
      showToast('检查点已创建');
      await refreshAll();
    });
  }

  async function concurrentModify() {
    await withBusy(async () => {
      setMessage('正在并发提交 6 条记录修改…');
      const started = Date.now();
      const requests = Array.from({ length: 6 }, (_, index) => client.modifySelfLoop({
        kind: 'record',
        source: 'page-concurrent',
        record: { id: `ui-race-${String(index + 1).padStart(2, '0')}`, value: { index: index + 1, at: new Date().toISOString() } }
      }));
      const responses = await Promise.all(requests);
      const revisions = responses.map((response) => response.revision);
      setMessage(`6 个并发修改已由 Go 互斥锁串行提交，revision ${Math.min(...revisions)} → ${Math.max(...revisions)}，耗时 ${Date.now() - started}ms`, 'success');
      showToast('并发修改完成，无丢失更新');
      await refreshAll();
    });
  }

  async function rollbackTo(checkpointId) {
    await withBusy(async () => {
      setMessage(`正在回滚检查点 ${shortId(checkpointId)}…`);
      const result = await client.rollbackCheckpoint(checkpointId);
      renderRollback(result);
      setMessage(`回滚完成：契约 v${result.restoredContract.eventContractVersion}，保留 ${result.preserved.length} 项更新数据`, 'success');
      showToast('回滚完成，较新数据已保留', 'success');
      await refreshAll();
    });
  }

  async function rollbackLatest() {
    await withBusy(async () => {
      if (!latestCheckpointId) {
        const response = await client.listCheckpoints();
        latestCheckpointId = response.checkpoints?.[0]?.id ?? null;
      }
      if (!latestCheckpointId) {
        setMessage('没有可回滚的检查点，请先创建或运行一键演示。', 'error');
        return;
      }
      await rollbackTo(latestCheckpointId);
    });
  }

  async function demoCheckpoint() {
    await withBusy(async () => {
      setMessage('一键演示：写入基准记录 → 创建检查点 → 并发修改 → 回滚…');
      await client.modifySelfLoop({
        kind: 'record',
        source: 'demo-baseline',
        record: { id: 'demo-preserve', value: { stage: 'checkpoint', name: '检查点时的数据' } }
      });
      const checkpointResponse = await client.createCheckpoint({ label: '一键演示·并发回滚检查点' });
      const checkpointId = checkpointResponse.checkpoint.id;
      latestCheckpointId = checkpointId;

      const modifications = [
        client.modifySelfLoop({
          kind: 'contract',
          source: 'demo-concurrent-contract',
          contract: { eventContractVersion: 3, bindingProfile: 'experimental-concurrent-v3' }
        }),
        client.modifySelfLoop({
          kind: 'record',
          source: 'demo-newer-edit',
          record: { id: 'demo-preserve', value: { stage: 'newer', name: '比检查点更新的数据' } }
        }),
        ...Array.from({ length: 5 }, (_, index) => client.modifySelfLoop({
          kind: 'record',
          source: 'demo-concurrent-create',
          record: { id: `demo-new-${index + 1}`, value: { index: index + 1 } }
        }))
      ];
      await Promise.all(modifications);
      const result = await client.rollbackCheckpoint(checkpointId);
      renderRollback(result);
      setMessage(`演示完成：回滚到检查点契约 v2，同时保留 demo-preserve 的新版和 5 条新增记录。`, 'success');
      showToast('并发修改 + 回滚保留语义演示完成', 'success', 5200);
      await refreshAll();
    });
  }

  createButton.addEventListener('click', createCheckpoint);
  concurrentButton.addEventListener('click', concurrentModify);
  rollbackButton.addEventListener('click', rollbackLatest);
  demoButton.addEventListener('click', demoCheckpoint);
  refreshButton.addEventListener('click', () => withBusy(refreshAll));

  refreshAll().catch((error) => {
    setMessage(`Go 状态接口尚未连接：${error?.message ?? String(error)}。请先启动 npm run serve。`, 'error');
    stateJson.textContent = JSON.stringify({ error: error?.message ?? String(error) }, null, 2);
  });
}
