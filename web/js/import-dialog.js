// Import dialog: reads a theme JSON from file or paste, validates the FULL
// candidate before handing it to the app. The app performs the atomic
// server commit and rollback; this module never mutates the active theme.
import { el, clear } from "./dom.js";
import { validateTheme, defaultTheme } from "./theme-model.js";

export function downloadThemeFile(theme, filename = `focus-outline-theme-v${theme.version}.json`) {
  const blob = new Blob([JSON.stringify(theme, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function createImportDialog(elements, { onImport }) {
  const { openBtn, dialog, fileInput, pasteArea, errorBox, confirmBtn, cancelBtn, sampleBtn } = elements;

  function showErrors(title, errors) {
    clear(errorBox);
    errorBox.hidden = false;
    errorBox.appendChild(el("p", { class: "import-error-title", "data-testid": "import-error-title", text: title }));
    const list = el("ul", { class: "import-error-list", "data-testid": "import-error-list" });
    for (const err of errors) {
      list.appendChild(el("li", { class: "import-error-item" }, [
        el("code", { class: "import-error-coord", text: err.coordinate || err.field || "theme/document" }),
        document.createTextNode(` ${err.code || "ERROR"}：${err.message}`),
      ]));
    }
    errorBox.appendChild(list);
  }

  function clearErrors() { errorBox.hidden = true; clear(errorBox); }

  function open() {
    clearErrors();
    pasteArea.value = "";
    fileInput.value = "";
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }

  function close() {
    if (dialog.open) dialog.close();
    else dialog.removeAttribute("open");
  }

  async function readFileIntoPaste() {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      pasteArea.value = await file.text();
      clearErrors();
    } catch (err) {
      showErrors("无法读取导入文件", [{ coordinate: `file/${file.name}`, code: "FILE_READ", message: err.message }]);
    }
  }

  async function confirmImport() {
    clearErrors();
    const text = pasteArea.value.trim();
    if (!text) {
      showErrors("没有可导入的主题内容", [{ coordinate: "import/paste", code: "EMPTY_INPUT", message: "请选择 JSON 文件或粘贴主题 JSON" }]);
      return;
    }
    let doc;
    try {
      doc = JSON.parse(text);
    } catch (err) {
      showErrors("JSON 解析失败，旧主题保持不变", [{ coordinate: "import/json", code: "BAD_JSON", message: err.message }]);
      return;
    }
    const result = validateTheme(doc);
    if (!result.ok) {
      showErrors(`候选主题有 ${result.errors.length} 个字段问题，未应用任何改动`, result.errors);
      return;
    }
    confirmBtn.disabled = true;
    try {
      const outcome = await onImport(doc);
      if (outcome?.ok) {
        close();
        return;
      }
      const serverErrors = outcome?.errors?.length ? outcome.errors : [{
        coordinate: outcome?.coordinate || "theme/import",
        code: outcome?.code || "IMPORT_FAILED",
        message: outcome?.message || "导入失败，已恢复旧值",
      }];
      showErrors(outcome?.message || "服务端拒绝导入，旧值已恢复", serverErrors);
    } catch (err) {
      showErrors(`导入请求失败，已恢复旧值：${err.message}`, [{ coordinate: "api/theme/import", code: err.code || "NETWORK_ERROR", message: err.message }]);
    } finally {
      confirmBtn.disabled = false;
    }
  }

  function loadSample() {
    pasteArea.value = JSON.stringify({ ...defaultTheme(), version: 8 }, null, 2);
    clearErrors();
  }

  openBtn.addEventListener("click", open);
  cancelBtn.addEventListener("click", close);
  confirmBtn.addEventListener("click", confirmImport);
  fileInput.addEventListener("change", readFileIntoPaste);
  sampleBtn?.addEventListener("click", loadSample);
  dialog.addEventListener("click", (event) => { if (event.target === dialog) close(); });

  return { open, close };
}
