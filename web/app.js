const $ = (sel) => document.querySelector(sel);

const CATEGORY_LABELS = {
  invalid_name: "不合法命名",
  duplicate: "重复标签",
  version_conflict: "版本冲突",
  in_use: "实例引用",
};

const RESERVED = new Set([
  "annotation-xml", "color-profile", "font-face", "font-face-src",
  "font-face-uri", "font-face-format", "font-face-name", "missing-glyph",
]);
const PCEN = /^[a-z](?:[.0-9_a-z-]|-)*-(?:[.0-9_a-z-]|-)*$/;

// 与 Go 接口规则一致的本地预诊断
function localValidate(name) {
  const diags = [];
  const add = (code, message) => diags.push({ category: "invalid_name", code, message });
  if (!name) {
    add("EMPTY_NAME", "标签名不能为空");
    return diags;
  }
  if (name !== name.toLowerCase()) add("UPPERCASE", "标签名必须全部小写");
  if (!name.includes("-")) add("NO_HYPHEN", "自定义元素标签名必须包含连字符 '-'");
  if (!PCEN.test(name)) add("BAD_CHARS", "标签名须以小写字母开头，仅含小写字母、数字、'.'、'_'、'-'");
  if (RESERVED.has(name)) add("RESERVED", "该名称是规范保留标签名，不能注册");
  return diags;
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  return { status: res.status, body: await res.json() };
}

function groupByCategory(diags) {
  const groups = {};
  for (const d of diags || []) {
    (groups[d.category] = groups[d.category] || []).push(d);
  }
  return groups;
}

function renderDiag(localDiags, serverResp) {
  const box = $("#diag");
  box.innerHTML = "";
  const renderGroup = (category, items, sourceNote) => {
    const div = document.createElement("div");
    div.className = `diag-group ${category}`;
    const title = CATEGORY_LABELS[category] || category;
    div.innerHTML = `<h3>${title}（${items.length}）</h3>`;
    const ul = document.createElement("ul");
    for (const d of items) {
      const li = document.createElement("li");
      li.textContent = `[${d.code}] ${d.message}`;
      ul.appendChild(li);
    }
    div.appendChild(ul);
    if (sourceNote) {
      const note = document.createElement("div");
      note.className = "diag-src";
      note.textContent = sourceNote;
      div.appendChild(note);
    }
    box.appendChild(div);
  };

  const localGroups = groupByCategory(localDiags);
  const serverDiags = serverResp ? (serverResp.body.diagnostics || serverResp.body.failures || []) : [];
  const serverGroups = groupByCategory(serverDiags);
  const categories = new Set([...Object.keys(localGroups), ...Object.keys(serverGroups)]);

  if (categories.size === 0) {
    const div = document.createElement("div");
    div.className = "diag-group ok";
    div.innerHTML = "<h3>诊断通过</h3><ul><li>未发现重复标签、不合法命名或版本冲突</li></ul>";
    box.appendChild(div);
    return;
  }
  for (const cat of categories) {
    const merged = [...(localGroups[cat] || []), ...(serverGroups[cat] || [])];
    const note = serverResp
      ? `本地诊断 ${(localGroups[cat] || []).length} 条；Go 接口响应 ${serverResp.status} ` +
        `${serverResp.body.code || "OK"}，失败条目 ${(serverGroups[cat] || []).length} 条`
      : "仅本地诊断（未调用接口）";
    renderGroup(cat, merged, note);
  }
}

function formPayload() {
  return {
    name: $("#f-name").value.trim(),
    version: $("#f-version").value.trim() || "1.0.0",
    source: $("#f-source").value,
    recordId: $("#f-record").value.trim(),
    force: $("#f-force").checked,
  };
}

async function onValidate() {
  const p = formPayload();
  const local = localValidate(p.name);
  const server = await api("/api/validate", { method: "POST", body: JSON.stringify(p) });
  renderDiag(local, server);
}

async function onRegister() {
  const p = formPayload();
  const local = localValidate(p.name);
  const resp = await api("/api/register", { method: "POST", body: JSON.stringify(p) });
  if (resp.body.ok) {
    renderDiag(local, null);
  } else {
    // 元素注册表命名冲突等失败响应：与本地诊断并排比对
    renderDiag(local, resp);
  }
  await refresh();
}

async function onCleanup() {
  await api("/api/cleanup", { method: "POST", body: "{}" });
  await refresh();
}

async function onUnload(name, version, instances) {
  if (instances > 0) {
    alert(`<${name}>@${version} 仍有 ${instances} 个页面实例，确认没有实例后才能卸载。`);
    return;
  }
  if (!confirm(`确认 <${name}>@${version} 没有任何实例引用，执行卸载？`)) return;
  const resp = await api(`/api/elements/${encodeURIComponent(name)}/unload`, {
    method: "POST",
    body: JSON.stringify({ version }),
  });
  if (!resp.body.ok) {
    renderDiag([], resp);
  }
  await refresh();
}

async function onInstance(name, version, delta) {
  await api(`/api/elements/${encodeURIComponent(name)}/instances`, {
    method: "POST",
    body: JSON.stringify({ version, delta }),
  });
  await refresh();
}

async function onReregister(name, version, source) {
  $("#f-name").value = name;
  $("#f-version").value = bumpVersion(version);
  $("#f-source").value = source;
  $("#f-record").value = "";
  $("#f-force").checked = false;
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function bumpVersion(v) {
  const parts = v.split(".");
  const last = parseInt(parts[parts.length - 1], 10);
  if (Number.isNaN(last)) return v + ".1";
  parts[parts.length - 1] = String(last + 1);
  return parts.join(".");
}

async function onTaskCancel(id) {
  await api(`/api/tasks/${id}/cancel`, { method: "POST", body: "{}" });
  await refresh();
}

async function onTaskResume(id) {
  await api(`/api/tasks/${id}/resume`, { method: "POST", body: "{}" });
  await refresh();
}

function renderRegistry(elements) {
  const tbody = $("#registry tbody");
  tbody.innerHTML = "";
  for (const el of elements) {
    for (const v of el.versions) {
      const tr = document.createElement("tr");
      const canUnload = v.status === "active" && v.instances === 0;
      tr.innerHTML = `
        <td>&lt;${el.name}&gt;</td>
        <td>${v.version}</td>
        <td><code>${v.hash}</code></td>
        <td><span class="badge ${v.status}">${v.status}</span></td>
        <td>${v.instances}</td>
        <td></td>`;
      const ops = tr.lastElementChild;
      if (v.status === "active") {
        ops.appendChild(btn("+实例", () => onInstance(el.name, v.version, 1)));
        ops.appendChild(btn("-实例", () => onInstance(el.name, v.version, -1)));
        const unload = btn("卸载", () => onUnload(el.name, v.version, v.instances));
        unload.disabled = !canUnload;
        unload.title = canUnload ? "无实例引用，可卸载" : "仍有实例引用，不能卸载";
        ops.appendChild(unload);
        ops.appendChild(btn("重新注册", () => onReregister(el.name, v.version, v.source)));
      }
      tbody.appendChild(tr);
    }
  }
}

function btn(label, onClick) {
  const b = document.createElement("button");
  b.className = "small";
  b.textContent = label;
  b.style.marginRight = "4px";
  b.addEventListener("click", onClick);
  return b;
}

function renderTasks(tasks) {
  const tbody = $("#tasks tbody");
  tbody.innerHTML = "";
  for (const t of tasks) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${t.id}</td>
      <td><code>${t.recordId}</code></td>
      <td>&lt;${t.name}&gt;@${t.version}${t.force ? "（强制）" : ""}</td>
      <td>${t.processed}/${t.steps.length}</td>
      <td><span class="badge ${t.status}">${t.status}</span></td>
      <td></td>`;
    const cell = tr.lastElementChild;
    if (t.status === "running") {
      cell.appendChild(btn("取消", () => onTaskCancel(t.id)));
    }
    if (t.status === "cancelled") {
      cell.appendChild(btn("从检查点恢复", () => onTaskResume(t.id)));
    }
    if (t.checkpoint) {
      const cp = document.createElement("div");
      cp.className = "checkpoint";
      cp.innerHTML = `差异来源已保留；未处理位置 <code>${t.checkpoint.processed}/${t.checkpoint.total}</code>` +
        `，剩余 <code>${t.checkpoint.remaining.join(" → ")}</code>`;
      cell.appendChild(cp);
    }
    tbody.appendChild(tr);
  }
}

function renderEvents(events) {
  const ul = $("#events");
  ul.innerHTML = "";
  for (const e of [...events].reverse()) {
    const li = document.createElement("li");
    li.textContent = e;
    ul.appendChild(li);
  }
}

async function refresh() {
  try {
    const { body } = await api("/api/state");
    renderRegistry(body.elements || []);
    renderTasks(body.tasks || []);
    renderEvents(body.events || []);
  } catch (err) {
    console.error("刷新状态失败", err);
  }
}

$("#btn-validate").addEventListener("click", onValidate);
$("#btn-register").addEventListener("click", onRegister);
$("#btn-cleanup").addEventListener("click", onCleanup);

refresh();
setInterval(refresh, 1000);
