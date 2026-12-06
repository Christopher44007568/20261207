"use strict";

/* ---------- 展项讲解：步骤数据与渲染 ---------- */

const GUIDE_STEPS = [
  {
    title: "第一件展品：青铜爵",
    text: "青铜爵是商代饮酒器，流、尾、柱、鋬俱全。讲解时请注意它腹底的烟炱痕迹，说明它曾被实际使用。",
    summary: "青铜爵 · 商代饮酒器 · 关注流柱与烟炱痕迹。",
    img: "https://picsum.photos/seed/bronze/640/360",
    alt: "青铜爵侧视图",
  },
  {
    title: "第二件展品：青瓷莲花尊",
    text: "南朝青瓷莲花尊，釉色青中泛灰。此图素材可能迟到或缺失，缺失时保留文字说明占位，讲解按钮始终可用。",
    summary: "青瓷莲花尊 · 南朝 · 釉色与莲瓣纹。",
    img: "missing-asset/lotus.jpg", // 故意缺失，演示素材失败占位
    alt: "青瓷莲花尊",
  },
  {
    title: "第三件展品：鎏金铜马",
    text: "汉代鎏金铜马，昂首挺立。讲解重点是马具细节与鎏金工艺在灯光下的反射变化。",
    summary: "鎏金铜马 · 汉代 · 马具细节与鎏金工艺。",
    img: "https://picsum.photos/seed/horse/640/360",
    alt: "鎏金铜马",
  },
];

const guideState = { index: 0 };

const els = {
  sidebar: document.getElementById("sidebar"),
  slider: document.getElementById("width-slider"),
  widthOut: document.getElementById("width-out"),
  printBtn: document.getElementById("print-btn"),
  stepTitle: document.getElementById("step-title"),
  stepProgress: document.getElementById("step-progress"),
  stepText: document.getElementById("step-text"),
  summaryText: document.getElementById("summary-text"),
  stepImg: document.getElementById("step-img"),
  mediaFallback: document.getElementById("media-fallback"),
  prevBtn: document.getElementById("prev-btn"),
  nextBtn: document.getElementById("next-btn"),
};

function renderStep() {
  const step = GUIDE_STEPS[guideState.index];
  els.stepTitle.textContent = step.title;
  els.stepProgress.textContent =
    `第 ${guideState.index + 1} / ${GUIDE_STEPS.length} 步`;
  els.stepText.textContent = step.text;
  els.summaryText.textContent = step.summary;
  els.prevBtn.disabled = guideState.index === 0;
  els.nextBtn.disabled = guideState.index === GUIDE_STEPS.length - 1;

  // 图片迟到或失败都不遮挡按钮：占位盒尺寸由 CSS 固定，
  // 失败时只把说明文字填进预留位。
  els.mediaFallback.hidden = true;
  els.stepImg.hidden = false;
  els.stepImg.alt = step.alt;
  els.stepImg.src = step.img;
}

els.stepImg.addEventListener("error", () => {
  els.stepImg.hidden = true;
  els.mediaFallback.hidden = false;
  els.mediaFallback.textContent =
    `素材加载失败 · ${GUIDE_STEPS[guideState.index].alt}（说明占位已保留）`;
});

els.prevBtn.addEventListener("click", () => {
  if (guideState.index > 0) { guideState.index -= 1; renderStep(); }
});
els.nextBtn.addEventListener("click", () => {
  if (guideState.index < GUIDE_STEPS.length - 1) {
    guideState.index += 1;
    renderStep();
  }
});

/* 布局由容器查询驱动，切换宽度只改 CSS，不触碰 guideState，
   因此用户换布局后仍停留在同一步骤。 */
els.slider.addEventListener("input", () => {
  els.sidebar.style.width = `${els.slider.value}px`;
  els.widthOut.textContent = `${els.slider.value}px`;
});
els.printBtn.addEventListener("click", () => window.print());

renderStep();

/* ---------- 容器查环节：双清单、草稿与焦点保持 ---------- */

const checkEls = {
  version: document.getElementById("api-version"),
  status: document.getElementById("check-status"),
  doneList: document.getElementById("done-list"),
  pendingList: document.getElementById("pending-list"),
  runBtn: document.getElementById("run-btn"),
  cancelBtn: document.getElementById("cancel-btn"),
  retryBtn: document.getElementById("retry-btn"),
  resetBtn: document.getElementById("reset-btn"),
};

/* 选择草稿：按步骤 id 记录勾选状态，后台刷新重渲染后恢复。
   sessionStorage 兜底，页面重载也不丢。 */
const DRAFT_KEY = "check-drafts";
const drafts = new Map(
  Object.entries(JSON.parse(sessionStorage.getItem(DRAFT_KEY) || "{}"))
);
function saveDrafts() {
  sessionStorage.setItem(DRAFT_KEY, JSON.stringify(Object.fromEntries(drafts)));
}

async function api(path) {
  const res = await fetch(path, { method: path.includes("state") ? "GET" : "POST" });
  const version = res.headers.get("X-Container-Check-Version");
  const body = await res.json();
  checkEls.version.textContent = version || body.version || "未知";
  return body;
}

function captureFocus() {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  if (el.dataset.focusKey) return { kind: "key", value: el.dataset.focusKey };
  if (el.dataset.stepId) {
    return { kind: "step", value: el.dataset.stepId, checked: el.checked };
  }
  return null;
}

function restoreFocus(saved) {
  if (!saved) return;
  let target = null;
  if (saved.kind === "key") {
    target = document.querySelector(`[data-focus-key="${saved.value}"]`);
  } else if (saved.kind === "step") {
    target = document.querySelector(`[data-step-id="${saved.value}"]`);
  }
  if (target && !target.disabled) target.focus({ preventScroll: true });
}

function renderCheck(state) {
  const focus = captureFocus(); // 后台刷新前记住焦点

  checkEls.status.textContent = state.running
    ? "容器查环节执行中……"
    : `空闲 · 已完成 ${state.done.length} 项，待处理 ${state.pending.length} 项`;
  checkEls.cancelBtn.disabled = !state.running;
  checkEls.runBtn.disabled = state.running;
  checkEls.retryBtn.disabled = state.running || state.pending.length === 0;

  checkEls.doneList.replaceChildren(
    ...state.done.map((s) => {
      const li = document.createElement("li");
      li.textContent = s.title;
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = "已完成";
      li.append(badge);
      return li;
    })
  );

  checkEls.pendingList.replaceChildren(
    ...state.pending.map((s) => {
      const li = document.createElement("li");
      if (s.status === "running") li.classList.add("running");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.dataset.stepId = s.id;
      box.checked = drafts.get(s.id) === true; // 恢复选择草稿
      box.addEventListener("change", () => {
        drafts.set(s.id, box.checked);
        saveDrafts();
      });
      const label = document.createElement("label");
      label.textContent = s.title;
      box.setAttribute("aria-label", `选择 ${s.title}`);
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = s.status === "running" ? "执行中" : "待处理";
      li.append(box, label, badge);
      return li;
    })
  );

  restoreFocus(focus); // 重渲染后把焦点放回原处
}

async function refresh() {
  try {
    renderCheck(await api("/api/container-check/state"));
  } catch {
    checkEls.status.textContent = "本地服务暂不可达，稍候自动重试。";
  }
}

checkEls.runBtn.addEventListener("click", async () => {
  renderCheck(await api("/api/container-check/run"));
});
checkEls.cancelBtn.addEventListener("click", async () => {
  // 取消后服务端保留“已完成 / 待处理”两份清单，分别渲染供用户处理
  renderCheck(await api("/api/container-check/cancel"));
});
checkEls.retryBtn.addEventListener("click", async () => {
  // 重试只触发 run：服务端仅执行仍处 pending 的步骤
  renderCheck(await api("/api/container-check/run"));
});
checkEls.resetBtn.addEventListener("click", async () => {
  drafts.clear();
  saveDrafts();
  renderCheck(await api("/api/container-check/reset"));
});

refresh();
setInterval(refresh, 1500); // 后台刷新：草稿与焦点由上面的机制保住
