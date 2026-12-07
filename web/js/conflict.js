/*
 * 冲突选择界面：
 * - 互斥字段逐条展示双方的值、最后修改时间与来源。
 * - 关闭（×）不丢弃任何一方：整个冲突存入 localStorage 待决区。
 * - 裁决后广播一次到其他标签页，并清除待决记录。
 */
(function (root) {
  const modal = () => document.getElementById("conflict-modal");
  const list = () => document.getElementById("conflict-list");
  const badge = () => document.getElementById("pending-badge");
  let activeConflict = null; // { id, items: [{field, reason, local, remote}] }
  const choices = {}; // field -> "local" | "remote"

  function fmtTime(ms) {
    return new Date(ms).toLocaleString();
  }

  function sideHtml(field, side, label, picked) {
    const src = side.sourceKnown ? side.source : "来源不明确";
    return (
      '<label class="side' + (picked ? " picked" : "") + '">' +
      '<input type="radio" name="cf-' + field + '" value="' + label + '"' +
      (picked ? " checked" : "") + ">" +
      '<span class="val">' + JSON.stringify(side.value) + "</span>" +
      '<span class="meta">修改时间：' + fmtTime(side.updatedAt) + "</span>" +
      '<span class="meta">来源：' + src + "</span>" +
      "</label>"
    );
  }

  function render() {
    if (!activeConflict) return;
    list().innerHTML = activeConflict.items
      .map((it) => {
        const picked = choices[it.field] || null;
        const reason =
          it.reason === "unknown-source"
            ? "较晚修改来源不明确，需人工裁决"
            : "双方同时修改，互斥字段";
        return (
          '<div class="conflict-item" data-field="' + it.field + '">' +
          '<div class="conflict-head"><b>' + it.field + "</b><i>" + reason + "</i></div>" +
          '<div class="sides">' +
          sideHtml(it.field, it.local, "local", picked === "local") +
          sideHtml(it.field, it.remote, "remote", picked === "remote") +
          "</div></div>"
        );
      })
      .join("");
    list().querySelectorAll("input[type=radio]").forEach((el) => {
      el.addEventListener("change", () => {
        choices[el.name.slice(3)] = el.value;
        render();
      });
    });
  }

  function refreshBadge() {
    const pending = Object.keys(root.Sync.loadPending()).length;
    badge().hidden = pending === 0;
    badge().textContent = "待决冲突 × " + pending;
  }

  function open(conflict) {
    activeConflict = conflict;
    Object.keys(choices).forEach((k) => delete choices[k]);
    modal().hidden = false;
    render();
  }

  // 关闭冲突页：双方值整体存入待决区，不丢失另一方设置。
  function close() {
    if (activeConflict) {
      root.Sync.savePending(activeConflict.id, activeConflict);
      activeConflict = null;
    }
    modal().hidden = true;
    refreshBadge();
  }

  function allPicked() {
    return activeConflict.items.every((it) => choices[it.field]);
  }

  // 裁决：应用选择 → 广播一次 → 清除待决 → 交由 App 决定是否封存历史。
  async function resolve() {
    if (!activeConflict || !allPicked()) {
      alert("请为每个互斥字段选择保留哪一方的值");
      return;
    }
    const picked = {};
    for (const it of activeConflict.items) {
      picked[it.field] = it[choices[it.field]];
    }
    const id = activeConflict.id;
    activeConflict = null;
    modal().hidden = true;
    root.Sync.clearPending(id);
    refreshBadge();
    root.Sync.broadcastResolved(id, picked); // 仅广播一次
    await root.App.applyResolved(picked);
  }

  function reopen(conflictId) {
    const pending = root.Sync.loadPending();
    if (pending[conflictId]) open(pending[conflictId]);
  }

  function init() {
    document.getElementById("conflict-close").addEventListener("click", close);
    document.getElementById("conflict-resolve").addEventListener("click", resolve);
    badge().addEventListener("click", () => {
      const ids = Object.keys(root.Sync.loadPending());
      if (ids.length) reopen(ids[0]);
    });
    refreshBadge();
  }

  root.ConflictUI = { init, open, close, refreshBadge };
})(window);
