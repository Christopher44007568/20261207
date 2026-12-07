import {
  pages,
  escapeHTML,
  sampleInfo,
  formatClock,
  formatDelay,
  shortSession,
  statusLabel,
  resultSpan,
  clampPercent,
} from "./format.js";

const templates = {
  shell: `
    <header class="topbar">
      <a class="brand" href="/" aria-label="JankLens 首页">
        <span class="brand-mark"><i></i><i></i><i></i></span>
        <span class="brand-word">JANK<span>LENS</span></span>
      </a>
      <div class="brand-divider"></div>
      <p class="brand-caption">INTERACTION<br>ATTRIBUTION</p>
      <div class="topbar-spacer"></div>
      <div class="live-session" id="liveSession"></div>
      <button class="button button-light" type="button" data-action="retest">
        <span class="button-icon">↻</span> 新会话重测
      </button>
    </header>
    <section class="page-rail" aria-label="页面分组">
      <div class="page-tabs" id="pageTabs"></div>
      <div class="group-meta" id="groupMeta"></div>
    </section>
    <main class="workspace">
      <div class="main-column">
        <section class="capture-card" id="captureCard">
          <div class="capture-heading">
            <div>
              <p class="eyebrow eyebrow-inverse"><span class="live-dot"></span> LIVE CAPTURE / <span id="capturePage"></span></p>
              <h1>一次操作，<br>完整的<span>归因链。</span></h1>
            </div>
            <div class="observer-list" aria-label="活动观测器">
              <p>OBSERVERS</p>
              <span>POINTER</span>
              <span>KEYBOARD</span>
              <span>RAF / CLS</span>
            </div>
          </div>
          <div class="demo-stage" id="demoStage"></div>
          <div class="round-strip" id="roundStrip"></div>
        </section>
        <section class="panel timeline-panel">
          <header class="panel-heading">
            <div>
              <p class="eyebrow">ATTRIBUTION / 02</p>
              <h2>交互归因时间线</h2>
            </div>
            <div class="timeline-legend">
              <span><i class="legend-long"></i>长任务</span>
              <span><i class="legend-shift"></i>布局偏移</span>
              <span><i class="legend-render"></i>渲染阶段</span>
              <span><i class="legend-missing"></i>未采样</span>
            </div>
          </header>
          <div class="timeline-meta" id="timelineMeta"></div>
          <div class="timeline-list" id="timelineList"></div>
        </section>
      </div>
      <aside class="rail">
        <section class="panel scenario-panel">
          <header class="panel-heading compact">
            <div>
              <p class="eyebrow">MOCK API / SCENE</p>
              <h2>场景切换器</h2>
            </div>
            <span class="api-badge">GO</span>
          </header>
          <div class="scenario-grid" id="scenarioGrid"></div>
          <div class="scenario-detail" id="scenarioDetail"></div>
        </section>
        <section class="panel queue-panel">
          <header class="panel-heading compact">
            <div>
              <p class="eyebrow">REVIEW QUEUE</p>
              <h2>待确认 <span class="count-badge" id="pendingCount">0</span></h2>
            </div>
            <span class="queue-note">取消项不会归档</span>
          </header>
          <div class="queue-list" id="pendingList"></div>
        </section>
        <section class="panel completed-panel">
          <header class="panel-heading compact">
            <div>
              <p class="eyebrow">COMPLETED / LOCKED</p>
              <h2>完成列表 <span class="count-badge" id="completedCount">0</span></h2>
            </div>
          </header>
          <div class="completed-list" id="completedList"></div>
        </section>
        <section class="panel system-panel">
          <div class="system-status" id="systemStatus"></div>
          <div class="log-list" id="logList" aria-label="引擎事件日志"></div>
          <div class="archive-list" id="archiveList"></div>
        </section>
      </aside>
    </main>
    <footer class="footer">
      <span>JANKLENS / LOCAL OBSERVABILITY LAB</span>
      <span>Go mock API · null ≠ 0 · session isolated</span>
    </footer>
    <div class="toast" id="toast" role="status" aria-live="polite"></div>
  `,
};

export function createView(app) {
  app.innerHTML = templates.shell;
  const refs = {};
  [
    "liveSession",
    "pageTabs",
    "groupMeta",
    "captureCard",
    "capturePage",
    "demoStage",
    "roundStrip",
    "timelineMeta",
    "timelineList",
    "scenarioGrid",
    "scenarioDetail",
    "pendingCount",
    "pendingList",
    "completedCount",
    "completedList",
    "systemStatus",
    "logList",
    "archiveList",
    "toast",
  ].forEach((name) => {
    refs[name] = document.getElementById(name);
  });

  let previousNotice = "";

  return function render(state) {
    refs.liveSession.innerHTML = liveSessionMarkup(state);
    refs.pageTabs.innerHTML = pageTabsMarkup(state);
    refs.groupMeta.innerHTML = groupMetaMarkup(state);
    refs.capturePage.textContent = pages[state.pageId]?.name || state.pageId;
    refs.demoStage.innerHTML = demoStageMarkup(state);
    refs.roundStrip.innerHTML = roundStripMarkup(state);
    refs.captureCard.dataset.captureState = state.round ? "active" : "idle";
    refs.timelineMeta.innerHTML = timelineMetaMarkup(state);
    refs.timelineList.innerHTML = timelineMarkup(state);
    refs.scenarioGrid.innerHTML = scenarioGridMarkup(state);
    refs.scenarioDetail.innerHTML = scenarioDetailMarkup(state);
    refs.pendingCount.textContent = String(
      state.records.filter((record) => record.status === "awaiting_confirmation").length,
    );
    refs.pendingList.innerHTML = pendingMarkup(state);
    const completed = state.records.filter((record) => record.status === "confirmed");
    refs.completedCount.textContent = String(completed.length);
    refs.completedList.innerHTML = completedMarkup(completed);
    refs.systemStatus.innerHTML = systemMarkup(state);
    refs.logList.innerHTML = logMarkup(state.logs);
    refs.archiveList.innerHTML = archiveMarkup(state.archives);

    const noticeKey = state.notice ? JSON.stringify(state.notice) : "";
    if (noticeKey && noticeKey !== previousNotice) {
      showToast(refs.toast, state.notice);
    }
    previousNotice = noticeKey;
  };
}

function liveSessionMarkup(state) {
  const scenario = state.scenarios.find((item) => item.id === state.activeScenarioId);
  return `
    <span class="record-led ${state.loadingSession ? "pending" : ""}"></span>
    <div>
      <label>${state.loadingSession ? "建立新会话" : "当前会话"}</label>
      <strong>${shortSession(state.session?.id)}</strong>
    </div>
    <span class="scenario-current">${escapeHTML(scenario?.short || "基线")}</span>
  `;
}

function pageTabsMarkup(state) {
  return Object.values(pages)
    .map(
      (page) => `
        <button
          class="page-tab ${state.pageId === page.id ? "active" : ""}"
          type="button"
          data-action="page"
          data-page="${page.id}"
          aria-current="${state.pageId === page.id ? "page" : "false"}"
        >
          <span class="page-tab-index">0${page.id === "catalog" ? "1" : "2"}</span>
          <span class="page-tab-copy">
            <span>${page.name}</span>
            <small>${page.eyebrow}</small>
          </span>
          <span class="page-tab-state">${state.pageId === page.id ? "CURRENT GROUP" : "SWITCH"}</span>
        </button>
      `,
    )
    .join("");
}

function groupMetaMarkup(state) {
  return `
    <p><span class="isolation-icon">⌁</span> 分组隔离</p>
    <span>${state.session ? "旧页面指标不会进入当前时间线" : "正在建立隔离会话"}</span>
  `;
}

function demoStageMarkup(state) {
  const page = pages[state.pageId] || pages.catalog;
  const disabled = !state.session || state.loadingSession || state.busy;
  const capturing = state.records.some(
    (record) => record.roundId === state.round?.id && record.status === "capturing",
  );
  const catalogProduct =
    state.pageId === "catalog"
      ? `
        <div class="product-object" aria-hidden="true">
          <span class="product-ring"></span>
          <span class="product-shape"></span>
        </div>
        <div class="product-details">
          <div class="product-kicker"><span>${page.accent}</span><span>SKU 44-19</span></div>
          <h3>静音编织耳塞</h3>
          <p class="product-note">轻量入耳 · 石墨黑</p>
          <div class="price-line" id="shiftTarget"><strong>¥ 199</strong><span>现货</span></div>
        </div>
      `
      : `
        <div class="order-glyph" aria-hidden="true"><span>✓</span></div>
        <div class="product-details">
          <div class="product-kicker"><span>${page.accent}</span><span>2 ITEMS</span></div>
          <h3>订单 #JL-2048</h3>
          <p class="product-note">静音耳塞 × 1 · 配送 ¥ 12</p>
          <div class="price-line" id="shiftTarget"><strong>¥ 211</strong><span>待支付</span></div>
        </div>
      `;
  return `
    <div class="stage-topline">
      <div class="stage-label"><span class="crosshair">+</span> INTERACTION SURFACE</div>
      <div class="stage-page"><span>${page.eyebrow}</span><b>${state.session?.pageId || state.pageId}</b></div>
    </div>
    <div class="demo-surface">
      <div class="demo-product">${catalogProduct}</div>
      <div class="demo-actions">
        <div class="capture-status ${capturing ? "is-live" : ""}">
          <span class="status-light"></span>
          ${capturing ? "正在采集本轮交互" : "等待下一次交互"}
        </div>
        <button
          class="action-button action-primary"
          type="button"
          data-action="capture"
          data-kind="pointer"
          data-target="${page.pointer}"
          ${disabled ? "disabled" : ""}
        >
          <span>
            <small>POINTER / CLICK</small>
            <b>${page.pointer}</b>
          </span>
          <span class="action-arrow">↗</span>
        </button>
        <button
          class="action-button action-keyboard"
          type="button"
          data-action="capture"
          data-kind="keyboard"
          data-target="${page.keyboard}"
          ${disabled ? "disabled" : ""}
        >
          <span>
            <small>KEYBOARD / ENTER</small>
            <b>${page.keyboard}</b>
          </span>
          <kbd>↵</kbd>
        </button>
        <p class="keyboard-tip"><kbd>Tab</kbd> 聚焦操作按钮，按 <kbd>Enter</kbd> 或 <kbd>Space</kbd> 也能开始归因。</p>
      </div>
    </div>
  `;
}

function roundStripMarkup(state) {
  const pending = state.records.filter((record) => record.status === "capturing");
  const release = state.lastRelease;
  const releaseText = release
    ? `上轮已释放 ${release.count || "0"} 个资源 · ${formatClock(release.at)}`
    : "尚无轮次资源需要释放";
  return `
    <div class="round-state ${pending.length ? "sampling" : ""}">
      <span class="round-pulse"></span>
      <div>
        <label>${pending.length ? "SAMPLING WINDOW OPEN" : "OBSERVER STANDBY"}</label>
        <strong>${pending.length ? "等待 Mock API 延迟响应…" : "点击或键盘操作开始新一轮"}</strong>
      </div>
    </div>
    <div class="round-release">
      <span class="release-icon">⤺</span>
      <span>${releaseText}</span>
    </div>
    <div class="round-budget">
      <label>ROUND RESOURCE</label>
      <b>${state.round ? "ACTIVE" : "RELEASED"}</b>
    </div>
  `;
}

function timelineMetaMarkup(state) {
  const scenario = state.scenarios.find((item) => item.id === state.activeScenarioId);
  return `
    <div class="session-chip">
      <span class="session-dot"></span>
      <span>SESSION</span>
      <b>${shortSession(state.session?.id)}</b>
      <span class="session-divider"></span>
      <span>${escapeHTML(pages[state.pageId]?.name || state.pageId)}</span>
    </div>
    <div class="timeline-facts">
      <span><b>${state.records.length}</b> 条交互</span>
      <span>${scenario?.name || "—"} · 延迟 ${formatDelay(scenario?.latencyMs || 0)}</span>
      <span class="isolation-fact">⌁ 页面代际 ${state.generation}</span>
    </div>
  `;
}

function timelineMarkup(state) {
  if (!state.session && state.loadingSession) {
    return emptyState("正在建立隔离会话", "新会话就绪后，交互样本会显示在这里。", "boot");
  }
  if (state.records.length === 0) {
    return emptyState(
      "还没有交互归因",
      "在上方操作区点击按钮，或聚焦按钮后按下 Enter / Space。",
      "empty",
    );
  }
  return state.records.map((record) => recordMarkup(record)).join("");
}

function emptyState(title, text, kind) {
  return `
    <div class="empty-state ${kind}">
      <div class="empty-graphic" aria-hidden="true">
        <span></span><span></span><span></span><i></i>
      </div>
      <strong>${title}</strong>
      <p>${text}</p>
    </div>
  `;
}

function recordMarkup(record) {
  const statusClass = record.status.replaceAll("_", "-");
  const result = record.result;
  const kindLabel = record.kind === "keyboard" ? "键盘操作" : "指针操作";
  const kindSymbol = record.kind === "keyboard" ? "⌨" : "↖";
  const disabledActions = record.status === "canceled" || record.status === "superseded";
  return `
    <article class="record status-${statusClass} ${record.pinned ? "is-pinned" : ""}">
      <header class="record-header">
        <div class="record-identity">
          <span class="record-no">${String(record.sequence + 1).padStart(2, "0")}</span>
          <span class="record-kind">${kindSymbol}<em>${kindLabel}</em></span>
          <div>
            <h3>${escapeHTML(record.target)} <span class="record-id">#${escapeHTML(record.id.split("-").pop())}</span></h3>
            <p>${formatClock(record.startedAt)} · ${escapeHTML(pages[record.pageId]?.name || record.pageId)} · ${record.roundId || "round"}</p>
          </div>
        </div>
        <div class="record-badges">
          ${record.pinned ? `<span class="pin-badge">⌾ 已固定</span>` : ""}
          <span class="state-pill ${statusClass}"><i></i>${statusLabel(record)}</span>
        </div>
      </header>
      <div class="record-content">
        ${metricGridMarkup(record)}
        ${result ? trackMarkup(record) : pendingTrackMarkup(record)}
      </div>
      ${
        disabledActions
          ? `<div class="record-footnote">${record.status === "canceled" ? "该任务已取消；即使迟到结果返回，也不会写入完成列表。" : "轮次已释放；迟到结果会被丢弃。"}</div>`
          : recordActionsMarkup(record)
      }
    </article>
  `;
}

function metricGridMarkup(record) {
  if (!record.result) {
    const pendingText =
      record.status === "capturing"
        ? "等待上游采样"
        : record.status === "error"
          ? "采样失败"
          : record.status === "canceled"
            ? "已取消"
            : "已释放";
    return `
      <div class="metric-grid is-pending">
        ${["输入延迟", "长任务", "布局偏移", "首帧完成"]
          .map(
            (label, index) => `
              <div class="metric-card loading">
                <label>${label}</label>
                <strong><span class="skeleton" style="--delay:${index * 80}ms"></span></strong>
                <small>${pendingText}</small>
              </div>
            `,
          )
          .join("")}
      </div>
    `;
  }

  const input = sampleInfo(record.result.inputLatencyMs, "ms");
  const longTask = sampleInfo(record.result.longTask?.durationMs, "ms");
  const shift = sampleInfo(record.result.layoutShift?.score, "", "score");
  const paint = sampleInfo(record.result.render?.inputToPaintMs, "ms");
  return `
    <div class="metric-grid">
      ${metricCard("输入延迟", input, "event-to-handler")}
      ${metricCard("长任务", longTask, longTaskMarkup(record.result.longTask))}
      ${metricCard("布局偏移", shift, shiftMarkup(record.result.layoutShift))}
      ${metricCard("首帧完成", paint, "input-to-first-paint")}
    </div>
    ${verdictMarkup(record)}
  `;
}

function metricCard(label, info, detail) {
  const sampleCode =
    info.value === null ? "<code>null</code>" : info.isZero ? "<code>sampled = 0</code>" : "<code>sampled</code>";
  return `
    <div class="metric-card ${info.className}" title="${escapeHTML(info.detail)}">
      <label>${label}</label>
      <strong>${info.text}</strong>
      <small>${detail} ${sampleCode}</small>
    </div>
  `;
}

function longTaskMarkup(longTask) {
  if (!longTask?.sampled) return "<span class=\"muted-detail\">无 longtask 样本</span>";
  return `<span>${longTask.count} 条 / 起点 ${Number(longTask.startedAtMs).toFixed(0)} ms</span>`;
}

function shiftMarkup(shift) {
  if (!shift?.sampled) return "<span class=\"muted-detail\">无 layout-shift 样本</span>";
  return `<span>${shift.sources?.length || 0} 个位移源</span>`;
}

function verdictMarkup(record) {
  const result = record.result;
  const longDuration = result.longTask?.sampled ? Number(result.longTask.durationMs?.value) : null;
  const shiftScore = result.layoutShift?.sampled ? Number(result.layoutShift.score?.value) : null;
  const renderPaint = result.render?.sampled ? Number(result.render.inputToPaintMs?.value) : null;
  let tone = "neutral";
  let title = "采样链路正常";
  let text = "输入、长任务、布局偏移与渲染阶段已绑定到同一次交互。";
  if (!result.longTask?.sampled || !result.layoutShift?.sampled || !result.render?.sampled) {
    tone = "missing";
    title = "采样缺失，保持 null";
    text = "缺少信号不等同于真实 0；空白指标不会被补零，也不会参与均值。";
  } else if (longDuration >= 50) {
    tone = "danger";
    title = "长任务主导卡顿";
    text = `${longDuration.toFixed(0)} ms 的主线程任务阻塞了后续渲染，布局偏移为 ${shiftScore.toFixed(3)}。`;
  } else if (shiftScore >= 0.1) {
    tone = "warning";
    title = "布局偏移主导";
    text = `CLS ${shiftScore.toFixed(3)} 发生在首帧之后，主线程长任务仅 ${longDuration.toFixed(0)} ms。`;
  } else if (longDuration === 0 && shiftScore === 0 && renderPaint === 0) {
    tone = "zero";
    title = "真实零延迟";
    text = "所有指标均被成功采样，测量值确实为 0，不是缺失或占位。";
  }
  return `
    <div class="verdict verdict-${tone}">
      <span class="verdict-mark"></span>
      <div><b>${title}</b><p>${text}</p></div>
      <em>${record.pinned ? "IMMUTABLE" : `REV ${result.revision}`}</em>
    </div>
  `;
}

function pendingTrackMarkup(record) {
  const copy = {
    capturing: ["MOCK RESPONSE IN FLIGHT", "等待延迟响应，输入已绑定到当前会话与页面代际。"],
    superseded: ["ROUND RELEASED", "请求与 RAF 资源已被释放，旧结果不能回写当前分组。"],
    canceled: ["CAPTURE CANCELED", "任务已取消，待确认内容不会进入完成列表。"],
    error: ["CAPTURE FAILED", record.error || "Mock API 未返回可用样本。"],
  }[record.status] || ["WAITING", "等待交互样本。"];
  return `
    <div class="track-pending ${record.status}">
      <div class="scanline"></div>
      <span class="track-pending-tag">${copy[0]}</span>
      <p>${escapeHTML(copy[1])}</p>
      <div class="pending-marks" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
    </div>
  `;
}

function trackMarkup(record) {
  const result = record.result;
  const renderMissing = !result.render?.sampled;
  const allMissing = !result.longTask?.sampled && !result.layoutShift?.sampled && renderMissing;
  if (allMissing) {
    return `
      <div class="missing-track">
        <span class="missing-icon">∅</span>
        <div>
          <b>该轮没有可用采样信号</b>
          <p>longtask、layout-shift 与渲染阶段均返回 null；此记录不会显示为“0 延迟”。</p>
        </div>
        <code>sampled: false</code>
      </div>
    `;
  }
  const total = Math.max(resultSpan(result) * 1.12, 80);
  const longTask = result.longTask;
  const shift = result.layoutShift;
  const phases = result.render?.phases || [];
  const longBar =
    longTask?.sampled && Number(longTask.durationMs?.value) > 0
      ? `
        <span
          class="track-long"
          style="left:${clampPercent(longTask.startedAtMs, total)}%;width:${clampPercent(
            Number(longTask.durationMs.value),
            total,
          )}%"
          title="长任务 ${Number(longTask.durationMs.value).toFixed(0)} ms"
        ><b>LT</b><em>${Number(longTask.durationMs.value).toFixed(0)} ms</em></span>
      `
      : "";
  const shiftMarker = shift?.sampled
    ? `
      <span
        class="track-shift ${Number(shift.score?.value) === 0 ? "zero-shift" : ""}"
        style="left:${clampPercent(shift.occurredAt, total)}%"
        title="布局偏移 ${Number(shift.score?.value).toFixed(3)}"
      ><i></i><em>CLS ${Number(shift.score?.value).toFixed(3)}</em></span>
    `
    : "";
  const phaseBars = phases
    .map(
      (phase, index) => `
        <span
          class="track-phase phase-${index % 4}"
          style="left:${clampPercent(phase.startMs, total)}%;width:${Math.max(
            clampPercent(phase.durationMs, total),
            0.5,
          )}%"
          title="${escapeHTML(phase.name)} ${formatMs(phase.durationMs)}"
        ></span>
      `,
    )
    .join("");
  const phaseChips = renderMissing
    ? `<span class="phase-chip missing">渲染阶段未采样</span>`
    : phases
        .map(
          (phase) => `<span class="phase-chip"><i class="phase-${phase.name.toLowerCase()}"></i>${escapeHTML(phase.name)} ${formatMs(phase.durationMs)}</span>`,
        )
        .join("");
  return `
    <div class="track-block">
      <div class="track-header">
        <span>INTERACTION → LONG TASK → CLS → RENDER</span>
        <span>0 — ${Math.round(total)} ms</span>
      </div>
      <div class="track" role="img" aria-label="交互、长任务、布局偏移和渲染阶段时间线">
        <span class="track-axis"></span>
        <span class="track-input"><i></i><em>INPUT</i></span>
        ${longBar}
        ${phaseBars}
        ${shiftMarker}
      </div>
      <div class="phase-chips">${phaseChips}</div>
    </div>
  `;
}

function formatMs(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return `${number < 10 ? number.toFixed(1) : number.toFixed(0)} ms`;
}

function recordActionsMarkup(record) {
  if (record.status === "capturing") {
    return `
      <div class="record-actions">
        <span class="action-hint">结果返回前取消，该轮资源会立即释放。</span>
        <button class="text-button danger" type="button" data-action="cancel" data-id="${record.id}">取消任务</button>
      </div>
    `;
  }
  if (record.status === "awaiting_confirmation") {
    return `
      <div class="record-actions">
        <span class="action-hint">${record.pinned ? "记录已冻结，后续采样不会覆盖。" : "确认后才会进入完成列表。"}</span>
        <button class="text-button" type="button" data-action="cancel" data-id="${record.id}">取消</button>
        <button class="text-button" type="button" data-action="pin" data-id="${record.id}" ${record.pinned ? "disabled" : ""}>
          ${record.pinned ? "已固定" : "固定记录"}
        </button>
        <button class="small-button primary" type="button" data-action="confirm" data-id="${record.id}">确认归档</button>
      </div>
    `;
  }
  if (record.status === "confirmed") {
    return `
      <div class="record-actions">
        <span class="action-hint">${record.pinned ? "⌾ 已完成 · 固定记录" : "⌾ 已完成，可固定为不可变样本。"}</span>
        <button class="text-button" type="button" data-action="pin" data-id="${record.id}" ${record.pinned ? "disabled" : ""}>
          ${record.pinned ? "已固定" : "固定记录"}
        </button>
      </div>
    `;
  }
  return "";
}

function scenarioGridMarkup(state) {
  return state.scenarios
    .map(
      (scenario) => `
        <button
          type="button"
          class="scenario-option tone-${escapeHTML(scenario.tone)} ${state.activeScenarioId === scenario.id ? "active" : ""}"
          data-action="scenario"
          data-scenario-id="${escapeHTML(scenario.id)}"
          aria-pressed="${state.activeScenarioId === scenario.id}"
        >
          <span class="scenario-pip"><i></i></span>
          <span class="scenario-name"><b>${escapeHTML(scenario.name)}</b><small>${escapeHTML(scenario.short)}</small></span>
          <span class="scenario-delay">${formatDelay(scenario.latencyMs)}</span>
        </button>
      `,
    )
    .join("");
}

function scenarioDetailMarkup(state) {
  const scenario = state.scenarios.find((item) => item.id === state.activeScenarioId);
  if (!scenario) {
    return `<p class="scenario-description">正在加载 Go mock API 场景…</p>`;
  }
  return `
    <div class="scenario-summary">
      <span class="scenario-tag">${escapeHTML(scenario.short)}</span>
      <p>${escapeHTML(scenario.description)}</p>
    </div>
    <div class="latency-meter">
      <span>MOCK RESPONSE DELAY</span>
      <div><i style="width:${Math.min(100, (scenario.latencyMs / 5000) * 100)}%"></i></div>
      <b>${formatDelay(scenario.latencyMs)}</b>
    </div>
    <p class="scenario-warning"><span>⌁</span> 切换场景会释放当前轮资源并新建会话，历史指标留在旧分组。</p>
  `;
}

function pendingMarkup(state) {
  const records = state.records.filter((record) => record.status === "awaiting_confirmation");
  if (records.length === 0) {
    return `
      <div class="queue-empty">
        <span>✓</span>
        <div><b>确认队列为空</b><p>采样结果返回后会先停在这里，确认后才归档。</p></div>
      </div>
    `;
  }
  return records
    .map(
      (record) => `
        <div class="queue-item ${record.pinned ? "pinned" : ""}">
          <div class="queue-item-copy">
            <span class="queue-seq">${String(record.sequence + 1).padStart(2, "0")}</span>
            <div>
              <b>${escapeHTML(record.target)}</b>
              <small>${record.kind === "keyboard" ? "KEYBOARD" : "POINTER"} · ${formatClock(record.startedAt)}${record.pinned ? " · 已固定" : ""}</small>
            </div>
          </div>
          <div class="queue-values">
            ${queueValue("LT", record.result?.longTask?.durationMs, "ms")}
            ${queueValue("CLS", record.result?.layoutShift?.score, "")}
            ${queueValue("RAF", record.result?.render?.inputToPaintMs, "ms")}
          </div>
          <div class="queue-actions">
            <button class="mini-button ghost" type="button" data-action="cancel" data-id="${record.id}">取消</button>
            <button class="mini-button" type="button" data-action="confirm" data-id="${record.id}">确认</button>
          </div>
        </div>
      `,
    )
    .join("");
}

function queueValue(label, sample, unit) {
  const info = sampleInfo(sample, unit);
  return `<span class="${info.className}"><label>${label}</label><b>${info.text}</b></span>`;
}

function completedMarkup(records) {
  if (records.length === 0) {
    return `<div class="completed-empty">尚无已确认记录。取消或待确认项不会出现在这里。</div>`;
  }
  return records
    .map(
      (record) => `
        <div class="completed-item">
          <span class="completed-check">✓</span>
          <div>
            <b>${escapeHTML(record.target)}</b>
            <small>${record.pinned ? "IMMUTABLE · " : ""}${formatClock(record.confirmedAt)} · ${record.kind === "keyboard" ? "键盘" : "点击"}</small>
          </div>
          <span class="completed-meta">LT ${queueValueRaw(record.result?.longTask?.durationMs, "ms")} / CLS ${queueValueRaw(record.result?.layoutShift?.score, "")}</span>
        </div>
      `,
    )
    .join("");
}

function queueValueRaw(sample, unit) {
  const info = sampleInfo(sample, unit);
  return info.value === null ? "null" : info.text.replace(` ${unit}`, "");
}

function systemMarkup(state) {
  const release = state.lastRelease;
  return `
    <div class="system-heading">
      <span class="eyebrow">RUNTIME BOUNDARY</span>
      <span class="engine-state ${state.round ? "active" : ""}">${state.round ? "ROUND ACTIVE" : "RESOURCES FREE"}</span>
    </div>
    <div class="system-facts">
      <span><label>当前轮</label><b>${state.round?.id || "无"}</b></span>
      <span><label>上轮释放</label><b>${release ? `${release.count} handles` : "—"}</b></span>
      <span><label>页面代际</label><b>${state.generation}</b></span>
    </div>
  `;
}

function logMarkup(logs) {
  if (logs.length === 0) {
    return `<div class="log-empty">等待引擎事件…</div>`;
  }
  return logs
    .slice(0, 6)
    .map(
      (entry) => `
        <div class="log-row log-${escapeHTML(entry.kind)}">
          <span class="log-time">${formatClock(entry.at)}</span>
          <span class="log-kind">${escapeHTML(logKindLabel(entry.kind))}</span>
          <div><b>${escapeHTML(entry.text)}</b>${entry.detail ? `<small>${escapeHTML(entry.detail)}</small>` : ""}</div>
        </div>
      `,
    )
    .join("");
}

function logKindLabel(kind) {
  return {
    round: "ROUND",
    release: "FREE",
    capture: "INPUT",
    result: "BIND",
    late: "DROP",
    isolate: "ISOLATE",
    cancel: "CANCEL",
    pin: "PIN",
    confirm: "DONE",
    session: "SESSION",
    error: "ERROR",
  }[kind] || "LOG";
}

function archiveMarkup(archives) {
  if (archives.length === 0) return "";
  return `
    <div class="archive-heading">
      <span>ISOLATED GROUPS</span>
      <b>${archives.length}</b>
    </div>
    ${archives
      .slice(0, 3)
      .map(
        (archive) => {
          const pinned = archive.records.filter((record) => record.pinned).length;
          return `
            <div class="archive-row">
              <span class="archive-pin">⌁</span>
              <div><b>${escapeHTML(archive.pageName)}</b><small>${escapeHTML(archive.scenarioName)} · ${archive.records.length} 条${pinned ? ` · 固定 ${pinned}` : ""}</small></div>
              <em>${escapeHTML(archive.reason)}</em>
            </div>
          `;
        },
      )
      .join("")}
  `;
}

function showToast(element, notice) {
  element.className = `toast visible ${notice.tone || "info"}`;
  element.innerHTML = `<b>${escapeHTML(notice.title)}</b><span>${escapeHTML(notice.text)}</span>`;
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => {
    element.className = "toast";
  }, 4200);
}
