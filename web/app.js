(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const appShell = $("#app-shell");
  const dialogLayerRoot = $("#dialog-layer");
  const toastRegion = $("#toast-region");
  const stackBadge = $("#dialog-stack-badge");
  const focusReadout = $("#focus-readout-value");
  const FOCUS_STATE_KEY = "complexDialogFocusDepth";
  const FOCUSABLE_SELECTOR = [
    "a[href]",
    "button:not([disabled])",
    "textarea:not([disabled])",
    "input:not([disabled])",
    "select:not([disabled])",
    "[tabindex]:not([tabindex='-1'])",
  ].join(",");

  let toastSequence = 0;

  function showToast(message, options = {}) {
    const toast = document.createElement("div");
    toast.className = `toast${options.warning ? " warning" : ""}`;
    toast.id = `toast-${++toastSequence}`;
    toast.textContent = message;
    toastRegion.append(toast);
    window.setTimeout(() => toast.remove(), options.duration ?? 4200);
  }

  function describeControl(element) {
    if (!(element instanceof HTMLElement)) {
      return "页面入口";
    }
    return element.dataset.focusLabel || element.getAttribute("aria-label") ||
      element.textContent?.trim().replace(/\s+/g, " ").slice(0, 32) || "页面入口";
  }

  function focusState(depth) {
    const current = history.state && typeof history.state === "object"
      ? history.state
      : {};
    return { ...current, [FOCUS_STATE_KEY]: depth };
  }

  function readHistoryDepth(state) {
    const depth = state && state[FOCUS_STATE_KEY];
    return Number.isInteger(depth) ? depth : null;
  }

  class DialogStack {
    constructor(root, appRoot) {
      this.root = root;
      this.appRoot = appRoot;
      this.layers = [];
      this.initialEntry = null;
      this.lastRestore = null;
      this.pendingCloseDepth = null;
      this.idSequence = 0;
      this.bindEvents();
      history.replaceState(focusState(0), "", location.href);
    }

    bindEvents() {
      document.addEventListener("keydown", (event) => this.handleKeydown(event));
      document.addEventListener("focusin", (event) => this.handleFocusIn(event));
      window.addEventListener("popstate", (event) => this.handlePopState(event));
    }

    handleKeydown(event) {
      const top = this.top();
      if (!top) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        if (top.kind === "danger") {
          showToast("请明确选择“取消并返回”或“确认危险操作”，浏览器返回与 Esc 均不能代替确认。", {
            warning: true,
          });
          this.focusTop();
          return;
        }
        this.closeTop();
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      const focusable = this.focusableIn(top.card);
      if (focusable.length === 0) {
        event.preventDefault();
        top.card.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    handleFocusIn(event) {
      const top = this.top();
      if (top && !top.card.contains(event.target)) {
        this.focusTop();
      }
    }

    handlePopState(event) {
      const targetDepth = readHistoryDepth(event.state);
      if (this.pendingCloseDepth !== null) {
        if (targetDepth === this.pendingCloseDepth) {
          this.pendingCloseDepth = null;
          return;
        }
        this.pendingCloseDepth = null;
      }
      if (targetDepth === null) {
        if (this.layers.length > 0) {
          history.pushState(focusState(this.layers.length), "", location.href);
        }
        return;
      }
      if (this.layers.length <= targetDepth) {
        return;
      }
      const top = this.top();
      if (top?.kind === "danger") {
        history.pushState(focusState(this.layers.length), "", location.href);
        showToast("浏览器返回不能绕过危险操作确认：请先取消或确认当前危险操作。", {
          warning: true,
          duration: 5200,
        });
        this.focusTop();
        return;
      }
      while (this.layers.length > targetDepth) {
        this.removeLayer(this.top(), { restoreFocus: true });
      }
    }

    open(options) {
      const active = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
      const trigger = options.trigger instanceof HTMLElement
        ? options.trigger
        : active && active !== document.body
          ? active
          : this.lastRestore;
      if (this.layers.length === 0) {
        this.initialEntry = trigger;
      }

      const id = options.id || `dialog-${++this.idSequence}`;
      const { item, card } = this.buildDialog({ ...options, id });
      const layer = {
        id,
        kind: options.kind,
        title: options.title,
        trigger,
        returnPoint: trigger,
        activeAtOpen: active,
        card,
        item,
        initialFocus: null,
      };

      const autofocus = card.querySelector("[data-auto-focus='true']");
      layer.initialFocus = autofocus || this.focusableIn(card)[0] || card;
      this.layers.push(layer);
      this.root.append(item);
      this.focusTop();
      this.sync();
      history.pushState(focusState(this.layers.length), "", location.href);
      this.focusTop();
      return layer;
    }

    buildDialog(options) {
      const item = document.createElement("div");
      item.className = "dialog-layer-item";
      item.dataset.dialogId = options.id;
      item.dataset.dialogKind = options.kind;

      const card = document.createElement("section");
      card.className = `dialog-card ${options.kind || "confirm"}`;
      card.id = `${options.id}-card`;
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-modal", "true");
      card.setAttribute("aria-labelledby", `${options.id}-title`);
      card.setAttribute("aria-describedby", `${options.id}-body`);
      card.tabIndex = -1;

      const head = document.createElement("header");
      head.className = "dialog-head";
      const icon = document.createElement("span");
      icon.className = `dialog-icon ${options.kind === "danger" ? "danger" : ""}`;
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = options.icon || (options.kind === "danger" ? "!" : "?");
      const titleWrap = document.createElement("div");
      titleWrap.className = "dialog-title-wrap";
      const kicker = document.createElement("p");
      kicker.className = "dialog-kicker";
      kicker.textContent = options.kicker || `FOCUS LAYER ${this.layers.length + 1}`;
      const title = document.createElement("h2");
      title.className = "dialog-title";
      title.id = `${options.id}-title`;
      title.textContent = options.title;
      titleWrap.append(kicker, title);
      const closeButton = document.createElement("button");
      closeButton.type = "button";
      closeButton.className = "dialog-close";
      closeButton.setAttribute("aria-label", `关闭${options.title}`);
      closeButton.dataset.focusLabel = `关闭${options.title}`;
      closeButton.textContent = "×";
      closeButton.addEventListener("click", () => this.closeLayer(findLayerById(this, options.id)));
      head.append(icon, titleWrap, closeButton);

      const body = document.createElement("div");
      body.className = "dialog-body";
      body.id = `${options.id}-body`;
      body.innerHTML = options.body;

      const actions = document.createElement("div");
      actions.className = "dialog-actions";
      for (const action of options.actions || []) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `button ${action.className || "ghost"}`;
        button.dataset.focusLabel = action.focusLabel || action.label;
        button.textContent = action.label;
        if (action.autoFocus) {
          button.dataset.autoFocus = "true";
        }
        if (action.disabled) {
          button.disabled = true;
        }
        button.addEventListener("click", () => {
          if (typeof action.onActivate === "function") {
            action.onActivate(findLayerById(this, options.id));
          }
        });
        actions.append(button);
      }

      let note = null;
      if (options.note) {
        note = document.createElement("p");
        note.className = "dialog-note";
        note.textContent = options.note;
      }
      card.append(head, body, actions);
      if (note) {
        card.append(note);
      }
      item.append(card);
      return { item, card };
    }

    closeTop(options = {}) {
      const top = this.top();
      if (!top) {
        return;
      }
      this.closeLayer(top, options);
    }

    closeLayer(layer, options = {}) {
      if (!layer || this.layers[this.layers.length - 1] !== layer) {
        return;
      }
      const shouldPopHistory = options.popHistory !== false;
      this.removeLayer(layer, { restoreFocus: options.restoreFocus !== false });
      if (shouldPopHistory) {
        this.pendingCloseDepth = this.layers.length;
        history.back();
      }
    }

    removeLayer(layer, options = {}) {
      const index = this.layers.lastIndexOf(layer);
      if (index === -1) {
        return;
      }
      this.layers.splice(index, 1);
      layer.item.remove();
      this.sync();
      if (options.restoreFocus !== false) {
        this.restoreFocus(layer);
      }
    }

    closeAll(options = {}) {
      const depth = this.layers.length;
      if (depth === 0) {
        return;
      }
      for (const layer of [...this.layers].reverse()) {
        layer.item.remove();
      }
      this.layers = [];
      this.lastRestore = this.initialEntry;
      this.sync();
      this.restoreInitialEntry();
      if (options.popHistory !== false && depth > 0) {
        this.pendingCloseDepth = 0;
        history.go(-depth);
      }
    }

    restoreFocus(layer) {
      let target = layer.trigger;
      if (!(target instanceof HTMLElement) || !target.isConnected) {
        target = layer.returnPoint;
      }
      if (!(target instanceof HTMLElement) || !target.isConnected) {
        target = this.top()?.trigger || this.initialEntry;
      }
      this.lastRestore = target;
      if (target instanceof HTMLElement && target.isConnected) {
        target.focus({ preventScroll: true });
      }
    }

    restoreInitialEntry() {
      const target = this.initialEntry;
      this.lastRestore = target;
      if (target instanceof HTMLElement && target.isConnected) {
        target.focus({ preventScroll: true });
      }
    }

    focusTop() {
      const top = this.top();
      if (!top) {
        return;
      }
      const target = top.initialFocus instanceof HTMLElement && top.initialFocus.isConnected
        ? top.initialFocus
        : top.card;
      const focusNow = () => {
        if (this.top() === top) {
          target.focus({ preventScroll: true });
        }
      };
      focusNow();
      setTimeout(focusNow, 0);
      requestAnimationFrame(focusNow);
    }

    focusableIn(root) {
      return [...root.querySelectorAll(FOCUSABLE_SELECTOR)].filter((element) => {
        if (element.hidden || element.getAttribute("aria-hidden") === "true") {
          return false;
        }
        const style = getComputedStyle(element);
        return style.display !== "none" && style.visibility !== "hidden";
      });
    }

    sync() {
      const hasLayers = this.layers.length > 0;
      this.appRoot.inert = hasLayers;
      if (hasLayers) {
        this.appRoot.setAttribute("aria-hidden", "true");
      } else {
        this.appRoot.removeAttribute("aria-hidden");
      }
      document.body.classList.toggle("stack-open", hasLayers);

      this.layers.forEach((layer, index) => {
        const isTop = index === this.layers.length - 1;
        const distance = this.layers.length - 1 - index;
        layer.item.style.setProperty("--stack-distance", String(distance));
        layer.item.classList.toggle("is-top", isTop);
        layer.item.inert = !isTop;
        layer.item.setAttribute("aria-hidden", isTop ? "false" : "true");
      });

      if (!hasLayers) {
        stackBadge.textContent = "焦点栈空闲";
        if (this.lastRestore) {
          focusReadout.textContent = `已回到「${describeControl(this.lastRestore)}」`;
        }
        return;
      }
      const top = this.top();
      stackBadge.textContent = `焦点栈 ${this.layers.length} 层`;
      focusReadout.textContent = `第 ${this.layers.length} 层 · 返回「${describeControl(top.trigger)}」`;
    }

    top() {
      return this.layers[this.layers.length - 1] || null;
    }

    snapshot() {
      return this.layers.map((layer, index) => ({
        index,
        id: layer.id,
        kind: layer.kind,
        trigger: describeControl(layer.trigger),
        returnPoint: describeControl(layer.returnPoint),
        top: index === this.layers.length - 1,
      }));
    }
  }

  function findLayerById(stack, id) {
    return stack.layers.find((layer) => layer.id === id);
  }

  const focusStack = new DialogStack(dialogLayerRoot, appShell);

  function openConfirmDialog() {
    focusStack.open({
      kind: "confirm",
      icon: "?",
      title: "确认更新批次记录？",
      kicker: "NESTED CONFIRMATION",
      body: `
        <p>此操作会更新当前草稿关联的批次记录，并联动复核人。确认前可先查看帮助，或继续进入危险确认层。</p>
        <div class="dialog-callout">
          当前层会单独保存触发控件。关闭本层时，焦点只回到“打开确认对话框”。
        </div>
      `,
      note: "可以继续叠放帮助层和危险确认层，背景内容会始终保持不可聚焦。",
      actions: [
        {
          label: "查看帮助",
          autoFocus: true,
          onActivate: openHelpDialog,
        },
        {
          label: "取消",
          onActivate: (layer) => focusStack.closeLayer(layer),
        },
        {
          label: "进入危险确认",
          className: "danger-outline",
          onActivate: openDangerDialog,
        },
      ],
    });
  }

  function openHelpDialog() {
    focusStack.open({
      kind: "help",
      icon: "i",
      title: "批次更新帮助",
      kicker: "CONTEXTUAL HELP",
      body: `
        <p>危险确认不会立即执行删除，它只收集一次明确确认。帮助层关闭后，焦点会回到打开它的“查看帮助”控件。</p>
        <div class="dialog-callout">
          每个对话框都独立保存触发控件和返回点。即使连续打开三层，也不会把焦点错还给页面入口。
        </div>
      `,
      note: "危险确认层可以从帮助层继续打开；中间层关闭时只恢复自己的触发项。",
      actions: [
        {
          label: "打开危险确认",
          className: "danger-outline",
          autoFocus: true,
          onActivate: openDangerDialog,
        },
        {
          label: "关闭帮助",
          onActivate: (layer) => focusStack.closeLayer(layer),
        },
      ],
    });
  }

  function openDangerDialog() {
    focusStack.open({
      kind: "danger",
      icon: "!",
      title: "确认危险操作",
      kicker: "IRREVERSIBLE ACTION",
      body: `
        <p>该操作会移除当前版本的配对草稿引用。危险确认层打开期间，背景内容、下层对话框及页面入口均不可聚焦。</p>
        <div class="dialog-callout danger">
          浏览器返回与 Esc 不能绕过本层确认。只有“确认危险操作”会执行操作，关闭或取消只返回触发本层的控件。
        </div>
      `,
      note: "确认后全部图层关闭，焦点回到最初入口；取消只关闭危险层。",
      actions: [
        {
          label: "取消并返回",
          autoFocus: true,
          onActivate: (layer) => focusStack.closeLayer(layer),
        },
        {
          label: "确认危险操作",
          className: "danger",
          onActivate: () => {
            showToast("危险操作已确认，所有对话框关闭，焦点回到最初入口。");
            focusStack.closeAll();
          },
        },
      ],
    });
  }

  async function api(path, options = {}) {
    const request = {
      method: options.method || "GET",
      headers: { Accept: "application/json" },
    };
    if (options.body !== undefined) {
      request.headers["Content-Type"] = "application/json";
      request.body = JSON.stringify(options.body);
    }
    const response = await fetch(path, request);
    const contentType = response.headers.get("content-type") || "";
    const payload = contentType.includes("application/json")
      ? await response.json()
      : await response.text();
    if (!response.ok) {
      const message = typeof payload === "object" && payload?.error
        ? payload.error
        : `请求失败（${response.status}）`;
      throw new Error(message);
    }
    return payload;
  }

  const sampleButton = $("#sample-button");
  const sampleStatus = $("#sample-status");
  const sampleResult = $("#sample-result");
  const sampleResultText = $("#sample-result-text");
  const focusDraft = $("#focus-draft");

  sampleButton.addEventListener("click", async () => {
    const draftBefore = focusDraft.value;
    sampleButton.disabled = true;
    sampleStatus.textContent = "Go 接口处理中，草稿区保持可编辑…";
    sampleStatus.classList.add("busy");
    sampleResult.hidden = true;
    try {
      const result = await api("/api/dialogs/sample", {
        method: "POST",
        body: { draft: draftBefore },
      });
      const unchanged = focusDraft.value === draftBefore;
      sampleResultText.textContent = unchanged
        ? `${result.message} 延迟 ${result.latencyMs}ms，当前草稿内容保持不变。`
        : `${result.message} 延迟 ${result.latencyMs}ms；等待期间产生的新编辑也没有被覆盖。`;
      sampleResult.hidden = false;
      sampleStatus.textContent = "延迟样例已完成";
      if (result.requestId) {
        sampleResultText.dataset.requestId = result.requestId;
      }
    } catch (error) {
      sampleStatus.textContent = "Go 样例请求失败";
      showToast(`样例接口错误：${error.message}`, { warning: true });
    } finally {
      sampleButton.disabled = false;
      sampleStatus.classList.remove("busy");
    }
  });

  const pairObjectList = $("#pair-object-list");
  const pairName = $("#pair-name");
  const pairCounterparty = $("#pair-counterparty");
  const pairVersion = $("#pair-version");
  const pairTaskState = $("#pair-task-state");
  const pairDraft = $("#pair-draft");
  const draftScope = $("#draft-scope");
  const taskID = $("#task-id");
  const taskVersionNote = $("#task-version-note");
  const pairHistory = $("#pair-history");
  const pairNotice = $("#pair-notice");
  const pairSyncBadge = $("#pair-sync-badge");
  const saveDraftButton = $("#save-draft");
  const runPairButton = $("#run-pair");
  const retryPairButton = $("#retry-pair");
  const concurrentPairButton = $("#concurrent-pair");

  const pairState = {
    objects: new Map(),
    order: [],
    localDrafts: new Map(),
    activeId: null,
    loadSequence: 0,
  };

  const taskStatusLabels = {
    running: "当前任务继续",
    queued: "新任务已排队",
    completed: "任务已完成",
    failed: "任务失败",
  };

  const dateFormatter = new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });

  function setPairNotice(message, important = false) {
    pairNotice.textContent = message;
    pairNotice.classList.toggle("important", important);
  }

  function activeObject() {
    return pairState.objects.get(pairState.activeId) || null;
  }

  function renderObjectTabs(options = {}) {
    const previousFocus = document.activeElement;
    const focusWasInList = pairObjectList.contains(previousFocus);
    pairObjectList.replaceChildren();
    for (const id of pairState.order) {
      const object = pairState.objects.get(id);
      if (!object) {
        continue;
      }
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "object-tab";
      tab.dataset.objectId = id;
      tab.dataset.focusLabel = `切换到 ${object.name}`;
      tab.setAttribute("aria-current", String(id === pairState.activeId));
      const name = document.createElement("strong");
      name.textContent = object.name;
      const meta = document.createElement("span");
      const task = object.currentTask ? ` · ${taskStatusLabels[object.currentTask.status] || object.currentTask.status}` : "";
      meta.textContent = `v${object.version} · ${object.counterparty}${task}`;
      tab.append(name, meta);
      tab.addEventListener("click", () => activatePair(id));
      pairObjectList.append(tab);
    }
    if (options.focusActive && focusWasInList) {
      const activeTab = pairObjectList.querySelector(`[data-object-id="${CSS.escape(pairState.activeId)}"]`);
      requestAnimationFrame(() => activeTab?.focus());
    }
  }

  function renderPair(options = {}) {
    const object = activeObject();
    if (!object) {
      return;
    }
    pairName.textContent = object.name;
    pairCounterparty.textContent = object.counterparty;
    pairVersion.textContent = `当前 v${object.version}`;
    pairSyncBadge.textContent = `对象独立暂存 · v${object.version}`;
    draftScope.textContent = `${object.name} · v${object.version}`;

    if (options.syncDraft) {
      const localDraft = pairState.localDrafts.get(object.id);
      pairDraft.value = localDraft ?? object.draft;
    }

    const currentTask = object.currentTask;
    pairTaskState.textContent = currentTask
      ? taskStatusLabels[currentTask.status] || currentTask.status
      : "无当前任务";
    taskID.textContent = currentTask?.id || "—";
    taskVersionNote.textContent = currentTask
      ? `绑定 v${currentTask.version} · 第 ${currentTask.attempt} 次`
      : "尚无任务；重试会为当前版本新建任务";

    pairHistory.replaceChildren();
    for (const entry of [...object.history].reverse()) {
      const item = document.createElement("li");
      const version = document.createElement("span");
      version.className = "history-version";
      version.textContent = `v${entry.version}`;
      const detail = document.createElement("span");
      detail.className = "history-detail";
      detail.textContent = `${entry.event} · ${entry.detail}`;
      const time = document.createElement("time");
      time.dateTime = entry.at;
      time.textContent = dateFormatter.format(new Date(entry.at));
      item.append(version, detail, time);
      pairHistory.append(item);
    }
  }

  function storeObjectFromServer(id, object, options = {}) {
    if (!object) {
      return;
    }
    pairState.objects.set(id, object);
    if (!pairState.localDrafts.has(id) && options.syncDraft !== false) {
      pairState.localDrafts.set(id, object.draft);
    }
    if (!pairState.order.includes(id)) {
      pairState.order.push(id);
    }
    renderObjectTabs();
    if (pairState.activeId === id) {
      renderPair({ syncDraft: options.syncDraft === true });
    }
  }

  async function saveDraftForObject(id, draft, options = {}) {
    pairState.localDrafts.set(id, draft);
    try {
      const object = await api(`/api/pairs/${encodeURIComponent(id)}/draft`, {
        method: "PUT",
        body: { draft },
      });
      storeObjectFromServer(id, object, { syncDraft: false });
      if (options.announce && pairState.activeId === id) {
        setPairNotice(`已保存「${object.name}」的独立暂存内容，不影响其他对象。`);
      }
      return object;
    } catch (error) {
      if (pairState.activeId === id) {
        setPairNotice(`暂存保存失败，本地草稿仍按对象保留：${error.message}`, true);
      }
      throw error;
    }
  }

  function activatePair(id) {
    if (!pairState.objects.has(id)) {
      return;
    }
    if (pairState.activeId && pairState.activeId !== id) {
      const previousId = pairState.activeId;
      const previousDraft = pairDraft.value;
      pairState.localDrafts.set(previousId, previousDraft);
      saveDraftForObject(previousId, previousDraft).catch(() => {});
    }
    pairState.activeId = id;
    const object = pairState.objects.get(id);
    const draft = pairState.localDrafts.has(id) ? pairState.localDrafts.get(id) : object.draft;
    pairDraft.value = draft;
    renderObjectTabs({ focusActive: true });
    renderPair({ syncDraft: false });
    setPairNotice(`已切换到「${object.name}」，只载入该对象的独立暂存内容。`);
  }

  async function loadPairs() {
    const sequence = ++pairState.loadSequence;
    const result = await api("/api/pairs");
    if (sequence !== pairState.loadSequence) {
      return;
    }
    pairState.objects.clear();
    pairState.order = [];
    for (const object of result.objects || []) {
      pairState.objects.set(object.id, object);
      pairState.order.push(object.id);
      if (!pairState.localDrafts.has(object.id)) {
        pairState.localDrafts.set(object.id, object.draft);
      }
    }
    if (pairState.order.length > 0) {
      pairState.activeId = pairState.order[0];
      const first = pairState.objects.get(pairState.activeId);
      pairDraft.value = pairState.localDrafts.get(pairState.activeId) ?? first.draft;
      renderObjectTabs();
      renderPair({ syncDraft: false });
    }
  }

  saveDraftButton.addEventListener("click", async () => {
    const object = activeObject();
    if (!object) {
      return;
    }
    saveDraftButton.disabled = true;
    try {
      await saveDraftForObject(object.id, pairDraft.value, { announce: true });
      showToast("当前对象的独立暂存已保存。");
    } catch (error) {
      showToast(`保存失败：${error.message}`, { warning: true });
    } finally {
      saveDraftButton.disabled = false;
    }
  });

  runPairButton.addEventListener("click", async () => {
    const object = activeObject();
    if (!object) {
      return;
    }
    const id = object.id;
    const draft = pairDraft.value;
    pairState.localDrafts.set(id, draft);
    runPairButton.disabled = true;
    try {
      const result = await api(`/api/pairs/${encodeURIComponent(id)}/run`, {
        method: "POST",
        body: { draft },
      });
      storeObjectFromServer(id, result.object, { syncDraft: false });
      if (pairState.activeId === id) {
        setPairNotice(
          `任务 ${result.task.id} 已创建，并绑定当前版本 v${result.task.version}。`,
        );
      }
      showToast(`已为 v${result.task.version} 创建任务 ${result.task.id}。`);
    } catch (error) {
      showToast(`创建任务失败：${error.message}`, { warning: true });
    } finally {
      runPairButton.disabled = false;
    }
  });

  retryPairButton.addEventListener("click", async () => {
    const object = activeObject();
    if (!object) {
      return;
    }
    const id = object.id;
    const draft = pairDraft.value;
    const previousTaskID = object.currentTask?.id || "none";
    const expectedVersion = object.version;
    pairState.localDrafts.set(id, draft);
    retryPairButton.disabled = true;
    try {
      const result = await api(`/api/pairs/${encodeURIComponent(id)}/retry`, {
        method: "POST",
        body: {
          taskId: previousTaskID,
          expectedVersion,
          draft,
        },
      });
      storeObjectFromServer(id, result.object, { syncDraft: false });
      if (pairState.activeId === id) {
        setPairNotice(
          `已重试为当前版本 v${result.task.version} 创建新任务 ${result.task.id}；旧任务 ${previousTaskID} 未被复用。`,
          true,
        );
      }
      showToast(`重试已绑定 v${result.task.version} 的新任务 ${result.task.id}。`);
    } catch (error) {
      showToast(`重试失败：${error.message}`, { warning: true });
    } finally {
      retryPairButton.disabled = false;
    }
  });

  concurrentPairButton.addEventListener("click", async () => {
    const object = activeObject();
    if (!object) {
      return;
    }
    const id = object.id;
    concurrentPairButton.disabled = true;
    try {
      const result = await api(`/api/pairs/${encodeURIComponent(id)}/concurrent`, {
        method: "POST",
        body: { summary: "检测到另一个会话修改了该复杂对环节对象" },
      });
      storeObjectFromServer(id, result.object, { syncDraft: false });
      if (pairState.activeId === id) {
        const task = result.object.currentTask;
        setPairNotice(
          task
            ? `并发版本已进入只读历史；当前任务 ${task.id} 继续执行，不因 v${result.object.version} 被取消。`
            : result.message,
          true,
        );
      }
      showToast("并发修改只追加只读历史，当前操作继续。");
    } catch (error) {
      showToast(`并发模拟失败：${error.message}`, { warning: true });
    } finally {
      concurrentPairButton.disabled = false;
    }
  });

  async function checkHealth() {
    const dot = $("#api-dot");
    const label = $("#api-status");
    try {
      const health = await api("/api/health");
      dot.classList.add("online");
      label.textContent = health.service === "complex-dialog-focus-stack"
        ? "Go 服务在线"
        : "Go 服务在线";
    } catch {
      dot.classList.remove("online");
      label.textContent = "Go 服务不可用";
    }
  }

  $("#open-confirm").addEventListener("click", openConfirmDialog);

  window.__complexDialogApp = {
    focusStack,
    openConfirmDialog,
    openHelpDialog,
    openDangerDialog,
    snapshot: () => focusStack.snapshot(),
    activePair: () => activeObject(),
    localDrafts: () => Object.fromEntries(pairState.localDrafts),
  };

  checkHealth();
  loadPairs().catch((error) => {
    showToast(`复杂对环节载入失败：${error.message}`, { warning: true, duration: 7000 });
  });
})();
