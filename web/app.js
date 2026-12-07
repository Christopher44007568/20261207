(function () {
  'use strict';

  var playground = document.getElementById('playground');
  var auditor = new DOMAuditor(playground, { notifyMs: 150 }).start();
  var activeRun = null;

  function $(id) { return document.getElementById(id); }

  function toast(message, kind) {
    var item = document.createElement('div');
    item.className = 'toast-item ' + (kind || '');
    item.textContent = message;
    $('toast').appendChild(item);
    setTimeout(function () { item.remove(); }, 4200);
  }

  function logEvent(text) {
    var item = document.createElement('div');
    item.className = 'record';
    var time = new Date().toLocaleTimeString();
    item.innerHTML = '<div class="top"><span></span><span class="seq">' + time + '</span></div>';
    item.querySelector('span').textContent = text;
    var log = $('eventLog');
    log.insertBefore(item, log.firstChild);
    while (log.children.length > 30) log.lastChild.remove();
  }

  function setStatus(kind, text) {
    var el = $('auditStatus');
    el.className = 'status ' + kind;
    $('auditStatusText').textContent = text;
  }

  auditor.on('change', function () { renderRecords(); });
  auditor.on('paused', function () {
    setStatus('paused', '已暂停（继续收集，不高频刷新）');
    $('btnPause').disabled = true;
    $('btnResume').disabled = false;
    logEvent('审计暂停：变化进入缓冲，顺序保留');
  });
  auditor.on('resumed', function (payload) {
    setStatus('running', '运行中');
    $('btnPause').disabled = false;
    $('btnResume').disabled = true;
    logEvent('审计恢复：合并刷新 ' + payload.flushed + ' 条缓冲记录');
    renderRecords();
  });
  auditor.on('replay', function (manifest) {
    logEvent('回放 ' + manifest.type + '：应用 ' + manifest.applied.length +
      '，跳过 ' + manifest.skipped.length);
    toast('回放完成：' + manifest.type);
  });
  auditor.on('run-created', function (run) {
    activeRun = run;
    logEvent('新建校验运行：' + run.label + '（' + run.steps.length + ' 个步骤）');
    renderRuns();
  });
  auditor.on('run-closed', function (run) {
    logEvent('运行已封存，结果不合并：' + run.label);
  });
  auditor.on('step-passed', function () { renderRuns(); });
  auditor.on('step-failed', function (payload) {
    renderRuns();
    var reason = payload.step.result && payload.step.result.response
      ? payload.step.result.response.code
      : payload.step.result.reason;
    logEvent('步骤失败 ' + payload.step.id + '：' + reason);
  });
  auditor.on('destroyed', function () {
    setStatus('destroyed', '已结束：观察器断开，记录清空');
  });

  function renderRecords() {
    var filter = auditor.getFilter();
    var records = auditor.getRecords(filter);
    var all = auditor.getRecords();
    var counts = all.reduce(function (acc, record) {
      acc[record.type] = (acc[record.type] || 0) + 1;
      return acc;
    }, { added: 0, attribute: 0, removed: 0 });
    $('recordCounts').innerHTML =
      '<span>新增 ' + counts.added + '</span>' +
      '<span>属性 ' + counts.attribute + '</span>' +
      '<span>删除 ' + counts.removed + '</span>' +
      '<span>当前筛选命中 ' + records.length + '</span>';

    var list = $('recordList');
    list.innerHTML = '';
    records.forEach(function (record) {
      var item = document.createElement('div');
      item.className = 'record ' + record.type + (record.paused ? ' paused-tag' : '');
      var title = record.type === 'attribute'
        ? record.node.name + ' @ ' + record.attributeName
        : record.type + ' · ' + record.node.name;
      var valueHtml = record.type === 'attribute'
        ? '<div class="meta"><code>' + escapeHtml(record.oldValue) + '</code> → <code>' +
          escapeHtml(record.newValue) + '</code></div>'
        : '<div class="meta">身份 <code>' + record.node.id + '</code> · 路径 ' +
          escapeHtml(record.node.path) + '</div>';
      item.innerHTML =
        '<div class="top"><span>' + title + '</span><span class="seq">#' + record.seq +
        (record.paused ? ' · 暂停期' : '') + '</span></div>' +
        valueHtml +
        '<div class="meta">来源 <code>' + escapeHtml(record.source) + '</code></div>';
      list.appendChild(item);
    });
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function demoCounter() { return playground.querySelectorAll('.demo-box').length + 1; }

  $('btnAdd').addEventListener('click', function () {
    auditor.withSource('demo:add', function () {
      var box = document.createElement('div');
      box.className = 'demo-box';
      box.setAttribute('data-demo', 'box');
      box.setAttribute('title', 'demo node ' + demoCounter());
      box.textContent = '节点 ' + demoCounter();
      playground.appendChild(box);
    });
  });

  $('btnAttr').addEventListener('click', function () {
    var target = playground.querySelector('.demo-box');
    if (!target) return toast('没有可修改的节点', 'error');
    auditor.withSource('demo:attribute', function () {
      var next = String(Date.now()).slice(-4);
      target.setAttribute('data-tick', next);
      target.setAttribute('title', 'tick ' + next);
    });
  });

  $('btnRemove').addEventListener('click', function () {
    var target = playground.querySelector('.demo-box');
    if (!target) return toast('没有可删除的节点', 'error');
    auditor.withSource('demo:remove', function () {
      playground.removeChild(target);
    });
  });

  $('btnBurst').addEventListener('click', function () {
    if (!auditor._paused) toast('请先暂停，再验证暂停期批量收集', 'error');
    auditor.withSource('demo:paused-burst', function () {
      for (var i = 0; i < 5; i++) {
        var box = document.createElement('div');
        box.className = 'demo-box';
        box.setAttribute('data-burst', String(i));
        box.textContent = '暂停期 ' + (i + 1);
        playground.appendChild(box);
      }
    });
  });

  $('btnPause').addEventListener('click', function () { auditor.pause(); });
  $('btnResume').addEventListener('click', function () { auditor.resume(); });

  $('btnReplayAdded').addEventListener('click', function () {
    var manifest = auditor.replayType('added');
    renderRecords();
    return manifest;
  });
  $('btnReplayAttr').addEventListener('click', function () {
    auditor.replayType('attribute');
  });
  $('btnReplayRemoved').addEventListener('click', function () {
    auditor.replayType('removed');
    renderRecords();
  });

  function readFilter() {
    var type = $('filterType').value;
    var source = $('filterSource').value.trim();
    return {
      types: type ? [type] : null,
      source: source || null
    };
  }

  $('btnApplyFilter').addEventListener('click', function () {
    auditor.setFilter(readFilter());
    activeRun = auditor.resetForNewContext('筛选后的运行');
    renderRecords();
    renderRuns();
    toast('筛选已应用，已另起独立运行，历史通过/失败不合并');
  });

  $('btnResetFilter').addEventListener('click', function () {
    $('filterType').value = '';
    $('filterSource').value = '';
    auditor.setFilter({});
    activeRun = auditor.resetForNewContext('重置筛选后的运行');
    renderRecords();
    renderRuns();
  });

  $('btnNewRun').addEventListener('click', function () {
    activeRun = auditor.createRun('手动运行 ' + new Date().toLocaleTimeString());
    renderRuns();
  });

  function verifyWithGoService(payload) {
    return fetch('/api/audit/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        runId: payload.runId,
        stepId: payload.stepId,
        seq: payload.seq,
        type: payload.type
      })
    }).then(function (response) {
      return response.json().catch(function () {
        return { ok: false, code: 'bad_json', message: '服务返回了无法解析的内容' };
      }).then(function (data) {
        data.httpStatus = response.status;
        return data;
      });
    }).catch(function (error) {
      // file:// 离线打开时没有本地服务，仍产生失败记录而不是中断运行。
      return {
        ok: false,
        code: 'service_unreachable',
        message: String(error && error.message || error),
        source: 'offline-page'
      };
    });
  }

  $('btnRetry').addEventListener('click', function () {
    if (!activeRun) {
      activeRun = auditor.createRun('自动运行');
    }
    var pendingBefore = activeRun.steps.filter(function (s) { return s.status === 'pending'; }).length;
    if (!pendingBefore) {
      toast('没有 pending 步骤：通过与失败记录均已冻结，不会重复执行');
      return;
    }
    auditor.retryRun(activeRun.id, verifyWithGoService).then(function (run) {
      renderRuns();
      var failed = run.steps.filter(function (s) { return s.status === 'failed'; }).length;
      toast('运行结束：失败 ' + failed + ' 条（通过/失败分栏，未合并）', failed ? 'error' : 'success');
    });
  });

  function renderRuns() {
    var container = $('runs');
    container.innerHTML = '';
    auditor.getRuns().slice().reverse().forEach(function (run) {
      var passed = run.steps.filter(function (s) { return s.status === 'passed'; });
      var failed = run.steps.filter(function (s) { return s.status === 'failed'; });
      var pending = run.steps.filter(function (s) { return s.status === 'pending'; });
      var el = document.createElement('div');
      el.className = 'run' + (run.closed ? ' closed' : '');
      el.innerHTML =
        '<div class="head"><strong>' + escapeHtml(run.label) + '</strong>' +
        '<span class="muted">' + (run.closed ? '已封存' : '当前') + '</span></div>' +
        '<div class="counts">' +
        '<span class="badge passed">通过 ' + passed.length + '</span>' +
        '<span class="badge failed">失败 ' + failed.length + '</span>' +
        '<span class="badge pending">待执行 ' + pending.length + '</span></div>' +
        '<div class="steps">' + run.steps.map(function (step) {
          return '<div class="step"><span>' + step.id + ' · ' + step.type +
            '（尝试 ' + step.attempts + '）</span><span class="badge ' + step.status + '">' +
            step.status + '</span></div>';
        }).join('') + '</div>';
      container.appendChild(el);
    });
  }

  $('btnHealth').addEventListener('click', function () {
    fetch('/api/health').then(function (r) { return r.json(); })
      .then(function (data) {
        $('serviceStatus').textContent = 'Go 服务在线：' + JSON.stringify(data);
        logEvent('健康检查成功：' + data.source);
      })
      .catch(function () {
        $('serviceStatus').textContent = 'Go 服务不可达（离线 file:// 模式），校验将记为 service_unreachable 失败。';
        logEvent('健康检查失败：页面仍可独立运行');
      });
  });

  $('btnClear').addEventListener('click', function () {
    auditor.withSource('demo:cleanup', function () {
      playground.innerHTML = '';
    });
    auditor.destroy();
    ['btnPause', 'btnResume', 'btnClear', 'btnAdd', 'btnAttr', 'btnRemove', 'btnBurst',
      'btnReplayAdded', 'btnReplayAttr', 'btnReplayRemoved', 'btnApplyFilter',
      'btnResetFilter', 'btnNewRun', 'btnRetry', 'btnHealth']
      .forEach(function (id) { $(id).disabled = true; });
    renderRecords();
    renderRuns();
    logEvent('清理完成：观察器断开，记录与运行一并结束');
    toast('审计器已销毁，页面不再产生任何记录');
  });

  window.__auditor = auditor;
  renderRecords();
})();
