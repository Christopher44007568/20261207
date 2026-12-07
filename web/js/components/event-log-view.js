import { clearNode, createElement, formatTime } from './ui-utils.js';

function tag(text, kind = 'muted') {
  return createElement('span', `tag ${kind}`, text);
}

export function createEventLogView(refs) {
  const { streamBody, summaryElement, quarantineList, quarantineBanner, metricsElement } = refs;

  function capRows(element, limit) {
    while (element.children.length > limit) element.lastElementChild?.remove();
  }

  function updateSummary() {
    if (!summaryElement) return;
    summaryElement.textContent = `事件表 ${streamBody.children.length} 行 · 隔离 ${quarantineList.querySelectorAll('.record-item').length} 条`;
  }

  function appendEvent(event, context = {}) {
    const row = createElement('tr');
    row.appendChild(createElement('td', 'mono', formatTime(event.timestamp)));

    const typeCell = createElement('td');
    typeCell.appendChild(createElement('div', 'mono', event.type));
    typeCell.appendChild(tag(`v${event.version}`, event.metadata?.relayed ? 'info' : 'muted'));
    row.appendChild(typeCell);

    const sourceCell = createElement('td');
    sourceCell.appendChild(createElement('div', 'mono', event.source?.componentId ?? 'unknown'));
    sourceCell.appendChild(createElement('div', 'record-meta', event.source?.componentName ?? ''));
    row.appendChild(sourceCell);

    const resultCell = createElement('td');
    if (event.canceled) {
      resultCell.appendChild(tag('已取消', 'warn'));
      resultCell.appendChild(createElement('div', 'record-meta', event.cancelReason ?? 'canceled'));
    } else if (event.metadata?.relayed) {
      resultCell.appendChild(tag('转发投递', 'info'));
    } else if (event.type === 'contract:diagnostic') {
      resultCell.appendChild(tag('系统诊断', 'muted'));
    } else {
      resultCell.appendChild(tag('已投递', 'ok'));
    }
    row.appendChild(resultCell);

    const joinedPath = (event.source?.path ?? []).map((item) => item.componentId).join(' → ');
    const path = joinedPath || context.scope?.descriptor?.componentId || '';
    const details = [`路径 ${path}`, context.phase ? `阶段 ${context.phase}` : ''];
    if (event.forwardedFrom) {
      details.push(`转发自 ${event.forwardedFrom.sourceComponentId}（${event.forwardedFrom.relayKey}）`);
    }
    if (event.type === 'contract:diagnostic') {
      details.push(event.payload?.message ?? event.payload?.code ?? '');
    }
    row.appendChild(createElement('td', 'mono', details.filter(Boolean).join('；')));

    streamBody.prepend(row);
    capRows(streamBody, 80);
    updateSummary();
  }

  function appendQuarantineRow(record) {
    const row = createElement('tr');
    row.appendChild(createElement('td', 'mono', formatTime(record.at)));

    const typeCell = createElement('td');
    typeCell.appendChild(createElement('div', 'mono', record.eventType ?? 'unknown'));
    typeCell.appendChild(tag(`v${record.eventVersion ?? '?'}`, 'bad'));
    row.appendChild(typeCell);
    row.appendChild(createElement('td', 'mono', record.source?.componentId ?? 'unknown'));

    const resultCell = createElement('td');
    resultCell.appendChild(tag('已隔离', 'bad'));
    resultCell.appendChild(createElement('div', 'record-meta', record.code));
    row.appendChild(resultCell);

    row.appendChild(createElement('td', 'mono', record.hint ?? record.reason ?? ''));
    streamBody.prepend(row);
    capRows(streamBody, 80);
    updateSummary();
  }

  function renderQuarantine(record) {
    const item = createElement('li', 'record-item quarantine');
    const title = createElement('strong', '', `${record.code} · ${record.eventType} v${record.eventVersion}`);
    const source = createElement('div', 'record-meta', `来源：${record.source?.componentId ?? 'unknown'} / ${record.source?.instanceId ?? '-'}`);
    const reason = createElement('div', '', record.reason);
    const hint = createElement('div', 'record-meta', record.hint ?? '');
    item.append(title, source, reason, hint);
    quarantineList.prepend(item);
    capRows(quarantineList, 20);

    quarantineBanner.classList.remove('hidden', 'success');
    quarantineBanner.classList.add('warning');
    quarantineBanner.textContent = `已隔离旧/不兼容事件：${record.hint ?? record.reason}`;
    updateSummary();
  }

  function renderMetrics(stats, counters) {
    clearNode(metricsElement);
    const cards = [
      ['合法转发', counters.forwardedCount, '次'],
      ['操作执行', counters.actionExecutions, '次'],
      ['取消操作', counters.canceledActions, '次'],
      ['隔离事件', counters.quarantined, '条'],
      ['活跃绑定', stats.activeCount, `/ ${stats.bindingCount}`],
      ['定向重绑', stats.totalRebinds, '次'],
      ['重复转发跳过', stats.dedupe.duplicateCount, '次']
    ];
    for (const [label, value, suffix] of cards) {
      const card = createElement('div', 'metric');
      card.appendChild(createElement('span', 'metric-label', label));
      card.appendChild(createElement('span', 'metric-value', `${value} `));
      card.lastElementChild.appendChild(createElement('small', '', suffix));
      metricsElement.appendChild(card);
    }

    for (const binding of stats.bindings ?? []) {
      const card = createElement('div', 'metric');
      card.appendChild(createElement('span', 'metric-label', binding.key));
      card.appendChild(createElement('span', 'metric-value', `gen ${binding.generation} `));
      card.lastElementChild.appendChild(createElement('small', '', binding.active ? 'active' : 'inactive'));
      card.appendChild(createElement('span', 'metric-label', `${binding.sourceId} · ${binding.type ?? ''}`));
      metricsElement.appendChild(card);
    }
  }

  function clear() {
    clearNode(streamBody);
    clearNode(quarantineList);
    quarantineBanner.classList.add('hidden');
    quarantineBanner.textContent = '';
    updateSummary();
  }

  return { appendEvent, appendQuarantineRow, renderQuarantine, renderMetrics, clear, updateSummary };
}
