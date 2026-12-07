/*
 * Arbitration panel. It renders the same canonical records the arbiter
 * executes and persists. When the panel becomes visible again (tab focus,
 * section expanded, mini window reopened) it triggers reconcile() against the
 * Go service so display, saved state and executed verdicts stay consistent.
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'mt.arbiter.records';

  class ArbitrationPanel {
    constructor(arbiter, elements) {
      this.arbiter = arbiter;
      this.body = elements.body;
      this.status = elements.status;
      this._renderScheduled = false;

      arbiter.on('record', () => this.scheduleRender());
      arbiter.on('synced', () => this.scheduleRender());
      arbiter.on('reconciled', (report) => this.afterReconcile(report));
      arbiter.on('hydrated', () => this.scheduleRender());
    }

    static loadSaved() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        return raw ? JSON.parse(raw) : [];
      } catch (_err) {
        return [];
      }
    }

    static save(record) {
      const all = ArbitrationPanel.loadSaved();
      const idx = all.findIndex((item) => item.id === record.id);
      if (idx >= 0) all[idx] = record;
      else all.push(record);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    }

    scheduleRender() {
      if (this._renderScheduled) return;
      this._renderScheduled = true;
      queueMicrotask(() => {
        this._renderScheduled = false;
        this.render();
      });
    }

    render() {
      const rows = this.arbiter.records.slice().reverse().map((rec) => {
        const verdictClass = rec.verdict === 'accepted' ? 'ok' : 'bad';
        const version = typeof rec.version === 'number' ? 'v' + rec.version : '待同步';
        const responseTime = rec.responseTime || '—';
        return `
          <tr>
            <td>${escapeHtml(rec.command)}</td>
            <td>${escapeHtml(rec.source)}</td>
            <td>${escapeHtml(rec.trackId || '—')}#${rec.trackVersion}</td>
            <td class="${verdictClass}">${escapeHtml(rec.verdict)}${
          rec.reason ? ' (' + escapeHtml(rec.reason) + ')' : ''
        }</td>
            <td>${escapeHtml(version)}</td>
            <td><time datetime="${escapeHtml(responseTime)}">${escapeHtml(responseTime)}</time></td>
          </tr>`;
      }).join('');
      this.body.innerHTML = rows || '<tr><td colspan="6">暂无裁决记录</td></tr>';
    }

    async reconcileWhenVisible() {
      this.status.textContent = '正在与本地服务对账…';
      try {
        const report = await this.arbiter.reconcile();
        const mismatchText = report.mismatches.length
          ? '，发现 ' + report.mismatches.length + ' 条不一致'
          : '，展示/保存/执行一致';
        this.status.textContent =
          '服务 ' + report.service + ' · 最新版本 v' + report.latest +
          ' · 响应时间 ' + report.responseTime + mismatchText;
      } catch (err) {
        this.status.textContent = '对账失败：' + err.message;
      }
    }

    afterReconcile(report) {
      this.render();
      if (report.mismatches.length) {
        this.status.classList.add('warn');
      } else {
        this.status.classList.remove('warn');
      }
    }
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  window.ArbitrationPanel = ArbitrationPanel;
  window.ARBITRATION_STORAGE_KEY = STORAGE_KEY;
})();
