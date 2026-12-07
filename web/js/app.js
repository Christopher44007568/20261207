/*
 * 主逻辑：加载偏好 → 渲染字段（含最后修改时间与来源）→
 * 本地编辑广播/上报 → 收到远端变更按字段合并 →
 * 无冲突自动合并（保留来源），互斥字段进入选择界面。
 * 冲突期间收到后台新版本：冲突完成后历史只读，现有操作继续。
 */
(function (root) {
  const state = {
    base: {}, // 与服务端一致的共同基线
    local: {}, // 本页当前字段（含本页未上报的编辑）
    version: 0,
    conflictOpen: false,
    pendingSeal: false, // 冲突期间收到后台新版本，完成后封存历史
  };

  const FIELDS = [
    { name: "theme", label: "主题", type: "select", options: ["light", "dark", "auto"] },
    { name: "language", label: "语言", type: "select", options: ["zh-CN", "en-US", "ja-JP"] },
    { name: "fontSize", label: "字号", type: "number" },
    { name: "notifications", label: "通知", type: "checkbox" },
    { name: "autoSave", label: "自动保存", type: "checkbox" },
  ];

  function fmtTime(ms) {
    return new Date(ms).toLocaleString();
  }

  function renderFields() {
    const tbody = document.getElementById("fields-body");
    tbody.innerHTML = FIELDS.map((f) => {
      const fv = state.local[f.name];
      if (!fv) return "";
      const src = fv.sourceKnown ? fv.source : "来源不明确";
      let input;
      if (f.type === "select") {
        input =
          '<select data-field="' + f.name + '">' +
          f.options
            .map(
              (o) =>
                '<option value="' + o + '"' + (fv.value === o ? " selected" : "") + ">" + o + "</option>"
            )
            .join("") +
          "</select>";
      } else if (f.type === "checkbox") {
        input = '<input type="checkbox" data-field="' + f.name + '"' + (fv.value ? " checked" : "") + ">";
      } else {
        input =
          '<input type="number" data-field="' + f.name + '" value="' + fv.value + '">';
      }
      return (
        "<tr><td>" + f.label + "</td><td>" + input + "</td>" +
        "<td>" + fmtTime(fv.updatedAt) + "</td><td>" + src + "</td></tr>"
      );
    }).join("");
    tbody.querySelectorAll("[data-field]").forEach((el) => {
      el.addEventListener("change", () => onEdit(el));
    });
    document.getElementById("version").textContent = "v" + state.version;
    document.getElementById("readonly-flag").hidden = !state.historyReadOnly;
  }

  function readInput(el) {
    if (el.type === "checkbox") return el.checked;
    if (el.type === "number") return Number(el.value);
    return el.value;
  }

  // 本地编辑：更新本页状态 → 广播给其他标签页 → 上报模拟器。
  async function onEdit(el) {
    const field = el.dataset.field;
    const fv = {
      value: readInput(el),
      updatedAt: Date.now(),
      source: root.Sync.tabId,
      sourceKnown: true,
    };
    state.local[field] = fv;
    root.Sync.broadcastChange(field, fv);
    const res = await root.Sync.pushField(field, fv, "tab edit");
    state.version = res.version;
    state.base[field] = fv;
    renderFields();
  }

  function conflictId() {
    return "cf-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
  }

  // 收到其他标签页的字段变更：按字段合并。
  function onRemoteChange(msg) {
    const remote = {};
    remote[msg.field] = msg.fv;
    const r = root.MergeEngine.mergeAll(state.base, state.local, remote);
    for (const [name, fv] of Object.entries(r.autoMerged)) {
      state.local[name] = fv; // 自动合并，keptSource 已保留在 fv.source
    }
    if (r.conflicted.length) {
      state.conflictOpen = true;
      root.ConflictUI.open({ id: conflictId(), items: r.conflicted });
    }
    renderFields();
  }

  // 其他标签页已完成裁决：直接应用选择结果（广播仅一次，此处只接收）。
  function onResolved(msg) {
    for (const [field, fv] of Object.entries(msg.choices)) {
      state.local[field] = fv;
      state.base[field] = fv;
    }
    root.ConflictUI.close();
    renderFields();
  }

  // 本页裁决完成：写回各字段；若冲突期间来了后台新版本，完成后封存历史。
  async function applyResolved(picked) {
    for (const [field, fv] of Object.entries(picked)) {
      state.local[field] = fv;
      state.base[field] = fv;
      const res = await root.Sync.pushField(field, fv, "conflict resolved");
      state.version = res.version;
    }
    state.conflictOpen = false;
    if (state.pendingSeal) {
      state.pendingSeal = false;
      await root.Sync.sealHistory(); // 冲突完成后历史只读，现有操作继续
    }
    renderFields();
  }

  // 后台新版本推送：拉取比对；冲突进行中则标记完成后封存历史。
  async function onServerEvent(ev) {
    if (ev.type === "sealed") {
      state.historyReadOnly = true;
      renderFields();
      return;
    }
    if (ev.type !== "version") return;
    const remote = await root.Sync.fetchPreferences();
    if (remote.version === state.version) return;
    state.version = remote.version;
    state.historyReadOnly = remote.historyReadOnly;
    const r = root.MergeEngine.mergeAll(state.base, state.local, remote.fields);
    for (const [name, fv] of Object.entries(r.autoMerged)) {
      state.local[name] = fv;
      state.base[name] = fv;
    }
    if (r.conflicted.length) {
      state.conflictOpen = true;
      state.pendingSeal = true; // 冲突中收到后台新版本
      root.ConflictUI.open({ id: conflictId(), items: r.conflicted });
    } else if (state.conflictOpen) {
      state.pendingSeal = true;
    }
    renderFields();
  }

  async function init() {
    const data = await root.Sync.fetchPreferences();
    state.version = data.version;
    state.base = data.fields;
    state.local = JSON.parse(JSON.stringify(data.fields));
    state.historyReadOnly = data.historyReadOnly;
    root.Sync.on("change", onRemoteChange);
    root.Sync.on("resolved", onResolved);
    root.Sync.subscribeServerEvents(onServerEvent);
    root.ConflictUI.init();
    renderFields();
  }

  root.App = { init, applyResolved };
  document.addEventListener("DOMContentLoaded", init);
})(window);
