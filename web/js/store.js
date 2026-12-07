window.RM = window.RM || {};

RM.STATUS = {
  read: { label: "已读", className: "status-read", badge: "status-read" },
  skipped: { label: "显式跳过", className: "status-skipped", badge: "status-skipped" },
  review: { label: "待复核", className: "status-review", badge: "status-review" },
  unmarked: { label: "未标记", className: "status-unmarked", badge: "" }
};

RM.DRAFT_STORAGE_KEY = "reading-marker-drafts-v1";
RM.SESSION_STORAGE_KEY = "reading-marker-session-v1";

RM.state = {
  data: null,
  filterStatus: "all",
  chapter: "all",
  drafts: {},
  sessionId: null,
  lastRun: null,
  lastRetry: null,
  remapReport: null,
  conflicts: [],
  checkpoints: [],
  rollbacks: [],
  busy: false
};

RM.loadDrafts = function loadDrafts() {
  try {
    const raw = window.localStorage.getItem(RM.DRAFT_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (_) {
    return {};
  }
};

RM.saveDrafts = function saveDrafts() {
  try {
    window.localStorage.setItem(RM.DRAFT_STORAGE_KEY, JSON.stringify(RM.state.drafts));
  } catch (_) {
    // 浏览器禁用本地存储时，当前页面内存中的草稿仍然保留。
  }
};

RM.loadSessionID = function loadSessionID() {
  try {
    return window.sessionStorage.getItem(RM.SESSION_STORAGE_KEY) || window.localStorage.getItem(RM.SESSION_STORAGE_KEY) || "";
  } catch (_) {
    return "";
  }
};

RM.saveSessionID = function saveSessionID(sessionId) {
  RM.state.sessionId = sessionId || "";
  try {
    if (sessionId) {
      window.sessionStorage.setItem(RM.SESSION_STORAGE_KEY, sessionId);
      window.localStorage.setItem(RM.SESSION_STORAGE_KEY, sessionId);
    } else {
      window.sessionStorage.removeItem(RM.SESSION_STORAGE_KEY);
      window.localStorage.removeItem(RM.SESSION_STORAGE_KEY);
    }
  } catch (_) {}
};

RM.state.drafts = RM.loadDrafts();
RM.state.sessionId = RM.loadSessionID();

RM.escapeHtml = function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
};

RM.markFor = function markFor(paragraphId) {
  const marks = (RM.state.data && RM.state.data.marks) || [];
  return marks.find((mark) => mark.paragraphId === paragraphId) || null;
};

RM.effectiveStatus = function effectiveStatus(paragraph) {
  const draft = RM.state.drafts[paragraph.id];
  if (draft && RM.STATUS[draft.status]) {
    return draft.status;
  }
  const mark = RM.markFor(paragraph.id);
  return mark && RM.STATUS[mark.status] ? mark.status : "unmarked";
};

RM.chapterTitle = function chapterTitle(chapterId) {
  const chapters = (RM.state.data && RM.state.data.document && RM.state.data.document.chapters) || [];
  const chapter = chapters.find((item) => item.id === chapterId);
  return chapter ? chapter.title : chapterId;
};

RM.filteredParagraphs = function filteredParagraphs() {
  const documentValue = RM.state.data && RM.state.data.document;
  const paragraphs = documentValue ? documentValue.paragraphs : [];
  return paragraphs.filter((paragraph) => {
    if (RM.state.chapter !== "all" && paragraph.chapterId !== RM.state.chapter) {
      return false;
    }
    if (RM.state.filterStatus === "all") {
      return true;
    }
    return RM.effectiveStatus(paragraph) === RM.state.filterStatus;
  });
};

RM.draftCount = function draftCount() {
  return Object.keys(RM.state.drafts).length;
};

RM.toast = function toast(message, kind) {
  const root = document.getElementById("toastRoot");
  if (!root) return;
  const node = document.createElement("div");
  node.className = `toast ${kind || ""}`.trim();
  node.textContent = message;
  root.appendChild(node);
  window.setTimeout(() => node.remove(), 3600);
};
