import { SelfLoopRunner } from '../core/self-loop.js';
import { EVENT_TYPES, createDefaultRegistry } from '../core/event-contract.js';
import { $, clearNode, createElement, showToast } from './ui-utils.js';

export function mountSelfLoopPanel({ client, bus = null }) {
  const contractCard = $('#contractCard');
  const statusElement = $('#selfLoopStatus');
  const gapList = $('#gapList');
  const sampleBody = $('#sampleItems');
  const jsonElement = $('#selfLoopJson');
  const standardButton = $('#runStandard');
  const placeholderButton = $('#runPlaceholder');
  const missingButton = $('#runMissing');
  const registry = createDefaultRegistry();
  const contract = registry.get(EVENT_TYPES.CATALOG_SELECTION);
  const runner = new SelfLoopRunner({ client, registry, bus });

  function renderContractCard() {
    clearNode(contractCard);
    const title = createElement('div', '', '组件契约：CatalogPicker → WorkspacePanel');
    title.appendChild(createElement('strong', 'mono', EVENT_TYPES.CATALOG_SELECTION));
    contractCard.appendChild(title);
    const lines = [
      `当前版本 v${contract.currentVersion}；总线只放行受支持版本 [${[...contract.supportedVersions].join(', ')}]。`,
      'v2 必需字段：selectionId、catalogId、items[]；每个 item 至少包含 id 与 label。',
      '依赖清单：catalog-sample-api（Go /api/contract/self-loop/sample）、selection-contract-v2（事件契约）。',
      '占位策略：placeholder=true、dataStatus=placeholder、provenance=placeholder 或 PLACEHOLDER-* 数据一律进入缺口，不作为最终答案。'
    ];
    for (const line of lines) contractCard.appendChild(createElement('div', 'record-meta', line));
  }

  function renderGaps(report) {
    clearNode(gapList);
    if (report.dependencyGaps.length === 0) {
      gapList.appendChild(createElement('li', 'empty', '无依赖缺口：契约、依赖、载荷和对账哈希均通过'));
      return;
    }
    for (const gap of report.dependencyGaps) {
      const item = createElement('li', `gap-item ${gap.severity === 'warning' ? 'warning' : ''}`);
      item.appendChild(createElement('strong', '', `${gap.code} · ${gap.message}`));
      const meta = [
        gap.dependencyId ? `dependency=${gap.dependencyId}` : '',
        gap.endpoint ? `endpoint=${gap.endpoint}` : '',
        gap.eventType ? `event=${gap.eventType}@${gap.version ?? ''}` : '',
        gap.serverChecksum ? `serverChecksum=${gap.serverChecksum.slice(0, 12)}…` : '',
        gap.localChecksum ? `localChecksum=${gap.localChecksum.slice(0, 12)}…` : ''
      ].filter(Boolean).join('；');
      if (meta) item.appendChild(createElement('div', 'record-meta mono', meta));
      gapList.appendChild(item);
    }
  }

  function renderItems(report) {
    clearNode(sampleBody);
    const items = report.acceptedItems;
    if (items.length === 0) {
      const row = createElement('tr');
      const cell = createElement('td', 'empty', report.status === 'ready' ? '没有可渲染条目' : '返回数据未通过自环节校验，未作为页面最终样例渲染');
      cell.colSpan = 5;
      row.appendChild(cell);
      sampleBody.appendChild(row);
      return;
    }
    for (const item of items) {
      const row = createElement('tr');
      row.append(
        createElement('td', 'mono', item.id),
        createElement('td', '', item.label),
        createElement('td', '', item.category ?? '-'),
        createElement('td', '', String(item.quantity ?? 1)),
        createElement('td', '', item.selectable === false ? '否' : '是')
      );
      sampleBody.appendChild(row);
    }
  }

  function renderReport(report) {
    statusElement.className = `status-line ${report.status === 'ready' ? 'success' : 'error'}`;
    const checksum = report.reconciliation;
    statusElement.textContent = [
      `自环节状态：${report.status}`,
      `缺口 ${report.dependencyGaps.length}`,
      `接受样例 ${report.acceptedItems.length}`,
      checksum ? `哈希对账 ${checksum.checksumMatch ? '一致' : '不一致/跳过'}` : ''
    ].join(' · ');
    renderGaps(report);
    renderItems(report);
    jsonElement.textContent = JSON.stringify({
      status: report.status,
      dependencyGaps: report.dependencyGaps,
      reconciliation: report.reconciliation,
      finalAnswer: report.finalAnswer,
      rawSample: report.rawSample
    }, null, 2);

    if (report.status === 'ready') {
      showToast('组件自环节闭环：Go 样例已通过契约与哈希对账', 'success');
    } else {
      showToast(`组件自环节发现 ${report.dependencyGaps.length} 个单独列出的缺口`, 'warn', 5200);
    }
  }

  async function run(scenario, button) {
    for (const candidate of [standardButton, placeholderButton, missingButton]) candidate.disabled = true;
    statusElement.className = 'status-line';
    statusElement.textContent = `正在请求 Go 接口模拟器（scenario=${scenario}）并执行契约校验…`;
    try {
      const report = await runner.run({ scenario });
      renderReport(report);
    } catch (error) {
      statusElement.className = 'status-line error';
      statusElement.textContent = `自环节运行失败：${error?.message ?? String(error)}`;
      showToast('自环节运行失败，详见缺口区域', 'error');
    } finally {
      for (const candidate of [standardButton, placeholderButton, missingButton]) candidate.disabled = false;
      button?.focus();
    }
  }

  standardButton.addEventListener('click', (event) => run('standard', event.currentTarget));
  placeholderButton.addEventListener('click', (event) => run('placeholder', event.currentTarget));
  missingButton.addEventListener('click', (event) => run('missing-dependency', event.currentTarget));

  renderContractCard();
}
