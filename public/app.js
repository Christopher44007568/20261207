import { ComponentStateStore } from "../src/component-state.js";
import { ComponentStateLoader } from "../src/component-state-loader.js";
import { ComponentStateView } from "../src/component-state-view.js";

const STORAGE_KEY = "component-state-demo/v2";
const items = [
  {
    id: "item-1",
    title: "构建配置",
    description: "可展开查看构建参数，并保留局部输入草稿。",
  },
  {
    id: "item-2",
    title: "发布流程",
    description: "选择项会进入“当前选择”，并参与筛选。",
  },
  {
    id: "item-3",
    title: "运行指标",
    description: "滚动列表和右侧面板后，局部滚动位置也会被保存。",
  },
];

const statusElement = document.querySelector('[data-role="status"]');
const activeElement = document.querySelector('[data-role="active-request"]');
const versionSelect = document.querySelector('[data-role="version"]');
const delaySelect = document.querySelector('[data-role="delay"]');

let requestCounter = 0;
let latestRequestId = null;
let warningCount = 0;

function setStatus(message) {
  statusElement.textContent = message;
}

function setActiveRequest(message) {
  activeElement.textContent = message;
}

const store = new ComponentStateStore({
  componentVersion: 2,
  componentId: "workspace",
  onWarning: (warning) => {
    warningCount += 1;
    console.warn(warning.code, warning.message);
  },
});
const loader = new ComponentStateLoader({
  store,
  baseUrl: window.location.origin || "http://127.0.0.1:8080",
});
const view = new ComponentStateView({
  root: document,
  store,
  items,
  onStatus: (message) => {
    if (warningCount > 0) {
      setStatus(`${message}（本次未知属性告警 ${warningCount} 项）`);
      warningCount = 0;
      return;
    }
    setStatus(message);
  },
});
view.attach();

function saveLocal() {
  const snapshot = view.saveSnapshot();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  setStatus(`已保存 v${snapshot.componentVersion} 快照`);
}

function restoreLocal() {
  const payload = localStorage.getItem(STORAGE_KEY);
  if (!payload) {
    setStatus("没有本地快照");
    return;
  }
  try {
    const snapshot = JSON.parse(payload);
    const restored = view.restoreSnapshot(snapshot);
    setStatus(
      `已恢复 ${restored.snapshot.savedAt} 的快照，当前状态完整性已校验`,
    );
  } catch (error) {
    setStatus(`恢复失败（${error.code ?? error.name}），当前状态未被覆盖`);
    console.error(error);
  }
}

async function loadFromBackend() {
  requestCounter += 1;
  const requestId = `ui-${Date.now()}-${requestCounter}`;
  latestRequestId = requestId;
  const version = Number(versionSelect.value);
  const delayMs = Number(delaySelect.value);
  setActiveRequest(`请求 ${requestId}（v${version}，${delayMs} ms）`);
  setStatus(`正在从 Go 后端加载 v${version}...`);
  warningCount = 0;

  try {
    const result = await loader.loadVersion(version, { requestId, delayMs });
    if (result.status === "applied") {
      if (result.data.length > 0) {
        view.setItems(result.data);
      }
      clearActiveIf(requestId);
      setStatus(
        `已应用 v${result.snapshot.componentVersion} 快照` +
          `，后端数据版本 v${version}`,
      );
      return;
    }
    if (result.status === "cancelled") {
      clearActiveIf(requestId);
      setStatus("请求已取消，完整的前一版本保持不变");
      return;
    }
    if (result.status === "ignored-late") {
      clearActiveIf(requestId);
      setStatus("迟到结果已忽略，完整的前一版本保持不变");
    }
  } catch (error) {
    clearActiveIf(requestId);
    setStatus(
      `加载失败（${error.code ?? error.name}），当前状态未被覆盖`,
    );
    console.error(error);
  }
}

function clearActiveIf(requestId) {
  if (latestRequestId === requestId) {
    latestRequestId = null;
    setActiveRequest("没有在途请求");
  }
}

function cancelLatest() {
  if (!latestRequestId) {
    setStatus("当前没有可取消的请求");
    return;
  }
  const requestId = latestRequestId;
  loader.cancel(requestId);
  clearActiveIf(requestId);
  setStatus("已独立取消最近请求，当前状态保持不变");
}

function replaceSelected() {
  const selectedId = store.serialize().selectedItems[0];
  const item =
    view.items.find((candidate) => candidate.id === selectedId) ??
    view.items[0];
  if (!item) {
    setStatus("没有可替换的对象");
    return;
  }
  const nextId = item.id.startsWith("replaced-")
    ? item.id
    : `replaced-${item.id}`;
  view.replaceItem(item.id, {
    ...item,
    id: nextId,
    title: `${item.title}（替换对象）`,
  });
  setStatus(`已替换 ${item.id} -> ${nextId}，保存结果已与视图同步`);
}

document.querySelector('[data-action="save"]').addEventListener("click", saveLocal);
document
  .querySelector('[data-action="restore"]')
  .addEventListener("click", restoreLocal);
document
  .querySelector('[data-action="load"]')
  .addEventListener("click", loadFromBackend);
document
  .querySelector('[data-action="cancel"]')
  .addEventListener("click", cancelLatest);
document
  .querySelector('[data-action="replace"]')
  .addEventListener("click", replaceSelected);

setStatus("就绪；事件绑定只建立一次，恢复快照不会重复绑定");
