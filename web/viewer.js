/* 指针锁定全景查看器
 * - 鼠标环视（Pointer Lock）+ 键盘替代（WASD/方向键）
 * - 退出锁定保存视角、清除移动状态；重新进入不沿用旧按键、角度不跳变
 * - 权限拒绝 / 页面隐藏：停止环视并清除移动状态，键盘替代保持可用
 * - 全景图替换后旧角度映射失效，视角重置
 */
"use strict";

const PITCH_LIMIT = 80; // degrees
const MOUSE_SENSITIVITY = 0.12; // deg per movement px
const KEY_SPEED = 90; // deg per second

const els = {
  stage: document.getElementById("stage"),
  camera: document.getElementById("camera"),
  cylinder: document.getElementById("cylinder"),
  mini: document.getElementById("mini"),
  miniCamera: document.getElementById("miniCamera"),
  miniCylinder: document.getElementById("miniCylinder"),
  lockBtn: document.getElementById("lockBtn"),
  lockHint: document.getElementById("lockHint"),
  fileInput: document.getElementById("fileInput"),
  failMode: document.getElementById("failMode"),
  reloadCfg: document.getElementById("reloadCfg"),
  status: document.getElementById("status"),
  log: document.getElementById("log"),
};

// 每个视图独立持有角度；主视图支持指针锁定。
function createView(cameraEl, cylinderEl) {
  return { cameraEl, cylinderEl, yaw: 0, pitch: 0 };
}

const mainView = createView(els.camera, els.cylinder);
const miniView = createView(els.miniCamera, els.miniCylinder);

const state = {
  locked: false,
  keys: new Set(), // 当前按下的移动键；任何中断都必须清空
  savedView: null, // 退出锁定时保存的 {yaw, pitch}
  imageUrl: "/assets/pano.png",
  segments: 48,
  speed: 1.0,
};

function logMsg(msg) {
  const li = document.createElement("li");
  li.textContent = `${new Date().toLocaleTimeString()} ${msg}`;
  els.log.prepend(li);
  while (els.log.children.length > 40) els.log.lastChild.remove();
}

function setStatus(msg, isError) {
  els.status.textContent = msg;
  els.status.classList.toggle("error", Boolean(isError));
}

function clampPitch(p) {
  return Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, p));
}

function normalizeYaw(y) {
  return ((y % 360) + 360) % 360;
}

// ---- 圆柱体全景 ----

function buildCylinder(view, imageUrl, segments) {
  const el = view.cylinderEl;
  el.textContent = "";
  const step = 360 / segments;
  // 段宽略重叠以避免接缝；半径由段宽推导。
  const segW = 64;
  const radius = Math.round(segW / 2 / Math.tan(Math.PI / segments)) + 1;
  for (let i = 0; i < segments; i++) {
    const seg = document.createElement("div");
    seg.className = "seg";
    seg.style.width = `${segW + 1}px`;
    seg.style.left = `${-segW / 2}px`;
    seg.style.backgroundImage = `url("${imageUrl}")`;
    seg.style.backgroundSize = `${segments * segW}px 100vh`;
    seg.style.backgroundPosition = `${-i * segW}px center`;
    seg.style.transform = `rotateY(${-i * step}deg) translateZ(${-radius}px)`;
    el.appendChild(seg);
  }
}

function renderView(view) {
  view.cameraEl.style.transform =
    `rotateX(${view.pitch}deg) rotateY(${view.yaw}deg)`;
}

function renderAll() {
  renderView(mainView);
  renderView(miniView);
}

// ---- 局部同步：只复制发生变化的字段，其余区域保持不变 ----

function syncField(source, target, field) {
  if (target[field] !== source[field]) {
    target[field] = source[field];
    renderView(target);
  }
}

function syncMainToMini(changed) {
  for (const f of changed) syncField(mainView, miniView, f);
}

function syncMiniToMain(changed) {
  for (const f of changed) syncField(miniView, mainView, f);
}

// ---- 移动状态 ----

// 任何中断（Esc 退出、权限拒绝、页面隐藏、窗口失焦）都必须清空按键，
// 保证恢复后不会沿用旧按键、也不会出现角度跳变。
function clearMovement(reason) {
  if (state.keys.size > 0) {
    state.keys.clear();
    logMsg(`移动状态已清除（${reason}）`);
  }
}

const KEY_DIRS = {
  ArrowLeft: "left", KeyA: "left",
  ArrowRight: "right", KeyD: "right",
  ArrowUp: "up", KeyW: "up",
  ArrowDown: "down", KeyS: "down",
};

window.addEventListener("keydown", (e) => {
  const dir = KEY_DIRS[e.code];
  if (!dir || e.repeat) return;
  state.keys.add(dir);
  e.preventDefault();
});

window.addEventListener("keyup", (e) => {
  const dir = KEY_DIRS[e.code];
  if (!dir) return;
  state.keys.delete(dir);
  e.preventDefault();
});

window.addEventListener("blur", () => clearMovement("窗口失焦"));

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    // 页面隐藏：停止环视；键盘替代在恢复可见后仍可操作（按键需重新按下）。
    clearMovement("页面隐藏");
  }
});

// ---- 渲染 / 移动主循环 ----

let lastTs = 0;
function tick(ts) {
  const dt = Math.min((ts - lastTs) / 1000, 0.1);
  lastTs = ts;
  if (state.keys.size > 0 && !document.hidden) {
    const v = KEY_SPEED * state.speed * dt;
    const changed = [];
    if (state.keys.has("left")) { mainView.yaw += v; }
    if (state.keys.has("right")) { mainView.yaw -= v; }
    if (state.keys.has("left") || state.keys.has("right")) {
      mainView.yaw = normalizeYaw(mainView.yaw);
      changed.push("yaw");
    }
    if (state.keys.has("up")) { mainView.pitch = clampPitch(mainView.pitch + v); }
    if (state.keys.has("down")) { mainView.pitch = clampPitch(mainView.pitch - v); }
    if (state.keys.has("up") || state.keys.has("down")) changed.push("pitch");
    renderView(mainView);
    syncMainToMini(changed);
  }
  requestAnimationFrame(tick);
}

// ---- Pointer Lock ----

function onLockChange() {
  state.locked = document.pointerLockElement === els.stage;
  if (state.locked) {
    // 重新进入：恢复保存的视角（不跳变），按键集合已是空集。
    if (state.savedView) {
      mainView.yaw = state.savedView.yaw;
      mainView.pitch = state.savedView.pitch;
      renderView(mainView);
      syncMainToMini(["yaw", "pitch"]);
    }
    els.lockHint.classList.add("hidden");
    setStatus("环视中：移动鼠标环视，Esc 退出");
    logMsg("进入 Pointer Lock");
  } else {
    // 退出锁定（含 Esc）：保存视角，清除移动状态。
    state.savedView = { yaw: mainView.yaw, pitch: mainView.pitch };
    clearMovement("退出锁定");
    els.lockHint.classList.remove("hidden");
    setStatus("已退出锁定：视角已保存，键盘替代仍可用");
    logMsg("退出 Pointer Lock，视角已保存");
  }
}

function onLockError() {
  // 权限拒绝：停止环视并清除移动状态；键盘替代保持可操作。
  state.locked = false;
  clearMovement("权限拒绝");
  setStatus("Pointer Lock 权限被拒绝：鼠标环视停用，键盘替代仍可用", true);
  logMsg("Pointer Lock 请求被拒绝");
}

els.lockBtn.addEventListener("click", () => {
  const p = els.stage.requestPointerLock();
  if (p && typeof p.catch === "function") p.catch(onLockError);
});
document.addEventListener("pointerlockchange", onLockChange);
document.addEventListener("pointerlockerror", onLockError);

document.addEventListener("mousemove", (e) => {
  if (!state.locked) return;
  mainView.yaw = normalizeYaw(mainView.yaw + e.movementX * MOUSE_SENSITIVITY);
  mainView.pitch = clampPitch(mainView.pitch - e.movementY * MOUSE_SENSITIVITY);
  renderView(mainView);
  syncMainToMini(["yaw", "pitch"]);
});

// ---- 同步视图拖动：局部变动只同步对应字段，主视图其余区域不变 ----

let drag = null;
els.mini.addEventListener("pointerdown", (e) => {
  drag = { x: e.clientX, y: e.clientY };
  els.mini.setPointerCapture(e.pointerId);
});
els.mini.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  drag = { x: e.clientX, y: e.clientY };
  const changed = [];
  if (dx !== 0) {
    miniView.yaw = normalizeYaw(miniView.yaw + dx * 0.3);
    changed.push("yaw");
  }
  if (dy !== 0) {
    miniView.pitch = clampPitch(miniView.pitch - dy * 0.3);
    changed.push("pitch");
  }
  renderView(miniView);
  syncMiniToMain(changed); // 只同步变动的角度分量
});
els.mini.addEventListener("pointerup", () => { drag = null; });
els.mini.addEventListener("pointercancel", () => { drag = null; });

// ---- 替换全景图：旧角度映射失效 ----

function replacePanorama(imageUrl) {
  state.imageUrl = imageUrl;
  buildCylinder(mainView, imageUrl, state.segments);
  buildCylinder(miniView, imageUrl, state.segments);
  // 旧角度对新图无意义：重置两个视图与已保存视角。
  state.savedView = null;
  clearMovement("替换全景图");
  for (const v of [mainView, miniView]) {
    v.yaw = 0;
    v.pitch = 0;
    renderView(v);
  }
  logMsg("全景图已替换，旧角度映射失效，视角已重置");
}

els.fileInput.addEventListener("change", () => {
  const file = els.fileInput.files && els.fileInput.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => replacePanorama(url);
  img.onerror = () => {
    URL.revokeObjectURL(url);
    setStatus("本地图片加载失败", true);
  };
  img.src = url;
});

// ---- 数据服务：成功 / 失败响应比较 ----

async function loadConfig() {
  const fail = els.failMode.value;
  const url = "/api/panorama" + (fail ? `?fail=${fail}` : "");
  let cfg;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    cfg = await res.json(); // 非法 JSON 在此抛出
    if (cfg.status !== "ok") {
      throw new Error(`业务失败 ${cfg.code || ""}: ${cfg.message || "未知"}`);
    }
  } catch (err) {
    // 失败响应：保留本地默认配置，仅提示，不影响查看器操作。
    setStatus(`数据服务失败（${err.message}），使用本地默认配置`, true);
    logMsg(`配置拉取失败：${err.message}`);
    return;
  }
  state.speed = typeof cfg.speed === "number" ? cfg.speed : 1.0;
  state.segments = cfg.segments || 48;
  replacePanorama(cfg.image || "/assets/pano.png");
  mainView.yaw = normalizeYaw(cfg.yaw || 0);
  mainView.pitch = clampPitch(cfg.pitch || 0);
  miniView.yaw = mainView.yaw;
  miniView.pitch = mainView.pitch;
  renderAll();
  setStatus(`配置已加载（${cfg.servedAt}），点击“进入环视”开始`);
  logMsg("配置拉取成功");
}

els.reloadCfg.addEventListener("click", loadConfig);

// ---- 初始化 ----

buildCylinder(mainView, state.imageUrl, state.segments);
buildCylinder(miniView, state.imageUrl, state.segments);
renderAll();
requestAnimationFrame((ts) => { lastTs = ts; requestAnimationFrame(tick); });
loadConfig();
