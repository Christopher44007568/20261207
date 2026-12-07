// Browser entry point: wires the virtual table to the Go summary service.

import { TableController } from "./table-controller.js";

const root = document.getElementById("tableViewport");
const status = document.getElementById("summaryStatus");

const controller = new TableController(root, {
  baseUrl: "",
  rowHeight: 36,
  pageSize: 50,
});

function renderHead(columns) {
  const head = root.querySelector("[data-table-head]");
  if (!head || columns.length === 0) {
	return;
  }
  const fragment = document.createDocumentFragment();
  for (const column of columns) {
	const th = document.createElement("th");
	th.textContent = column.name;
	th.setAttribute("scope", "col");
	const button = document.createElement("button");
	button.type = "button";
	button.dataset.sort = column.key;
	button.textContent = "排序";
	button.setAttribute("aria-label", `按${column.name}排序`);
	th.appendChild(button);
	fragment.appendChild(th);
  }
  head.replaceChildren(fragment);
  root.setAttribute("aria-colcount", String(columns.length));
}

const unsubscribe = controller.store.subscribe((state) => {
  root.setAttribute("aria-rowcount", String(state.totalRows));
  if (status) {
	status.textContent =
	  `第 ${state.currentRow} 行 / 共 ${state.totalRows} 行，` +
	  `已选 ${state.selectedCount} 行，修订版本 ${state.revision}`;
  }
  if (state.columns.length > 0 && root.querySelector("[data-table-head]")?.children.length === 0) {
	renderHead(state.columns);
  }
});

document.getElementById("sortAsc").addEventListener("click", () => {
  const column = document.getElementById("sortColumn").value;
  controller.applySort([{ column, order: "asc" }]);
});
document.getElementById("sortDesc").addEventListener("click", () => {
  const column = document.getElementById("sortColumn").value;
  controller.applySort([{ column, order: "desc" }]);
});
document.getElementById("leaveTable").addEventListener("click", () => {
  controller.leaveTable();
  root.blur();
});

window.addEventListener("beforeunload", () => {
  unsubscribe();
  controller.destroy();
});

controller.init().catch((error) => {
  status.textContent = `表格初始化失败：${error.message}`;
});
