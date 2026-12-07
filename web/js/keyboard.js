// keyboard.js — 纯键盘快捷键映射与绑定。
// 所有主流程都有键盘路径；输入控件内不劫持字母/数字，避免影响搜索与下拉框。

export const SHORTCUT_HELP = [
  { keys: ["1", "2", "3", "4", "5", "6"], action: "为当前样本选择对应标签" },
  { keys: ["→", "↓", "J", "N", "Enter"], action: "跳到下一条" },
  { keys: ["←", "↑", "K", "P"], action: "退回上一条" },
  { keys: ["Shift", "→/←/↑/↓"], action: "按当前队列顺序扩展选择范围" },
  { keys: ["Ctrl", "A"], action: "选择当前筛选/排序视图的全部样本" },
  { keys: ["X"], action: "勾选 / 取消当前样本到批量范围" },
  { keys: ["Ctrl", "Enter"], action: "批量确认所选范围" },
  { keys: ["B"], action: "批量确认所选范围（单键别名）" },
  { keys: ["R"], action: "失败后续跑（仅重发失败项，复用成功结果）" },
  { keys: ["Ctrl", "Z"], action: "撤销上一次标签修改（恢复原标签与队列位置）" },
  { keys: ["U"], action: "撤销上一次标签修改（单键别名）" },
  { keys: ["?"], action: "打开 / 关闭快捷键说明" },
  { keys: ["Esc"], action: "关闭说明 / 清除选择范围 / 失焦" },
];

function isEditableTarget(target) {
  if (!target || !target.tagName) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    Boolean(target.isContentEditable)
  );
}

// 把一次键盘事件翻译成动作描述；返回 null 表示不处理（交给浏览器/控件原生行为）。
export function actionFromEvent(event, context = {}) {
  const target = event.target;
  const editable = isEditableTarget(target);
  const key = event.key;
  const lower = typeof key === "string" ? key.toLowerCase() : "";
  const ctrl = event.ctrlKey || event.metaKey;

  if (key === "Escape") {
    return { type: "escape", modalOpen: Boolean(context.modalOpen) };
  }

  if (context.modalOpen) return null;
  if (editable) return null;

  // 焦点在按钮/链接上时，Enter/Space 交给原生点击，避免与全局“下一条”重复。
  const isActivationTarget =
    target && (target.tagName === "BUTTON" || target.tagName === "A");

  if (ctrl && !event.shiftKey && lower === "z") return { type: "undo" };
  if (ctrl && lower === "a") return { type: "select-all" };
  if ((ctrl || event.metaKey) && key === "Enter") return { type: "batch" };
  if (ctrl || event.metaKey || event.altKey) return null;

  if (/^[1-6]$/.test(key)) return { type: "label", key };

  if (key === "?" || (event.code === "Slash" && event.shiftKey)) {
    return { type: "help" };
  }
  if (key === "F1") {
    event.preventDefault?.();
    return { type: "help" };
  }

  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return event.shiftKey ? { type: "extend", delta: 1 } : { type: "next" };
    case "ArrowLeft":
    case "ArrowUp":
      return event.shiftKey ? { type: "extend", delta: -1 } : { type: "prev" };
    case "Enter":
      return isActivationTarget ? null : { type: "next" };
    case "j":
    case "J":
    case "n":
    case "N":
      return { type: "next" };
    case "k":
    case "K":
    case "p":
    case "P":
      return { type: "prev" };
    case "x":
    case "X":
      return { type: "toggle-select" };
    case "b":
    case "B":
      return { type: "batch" };
    case "u":
    case "U":
      return { type: "undo" };
    case "r":
    case "R":
      return { type: "retry" };
    default:
      return null;
  }
}

// bindKeyboard 在 window 上绑定 keydown，把动作分发给 handlers。
// handlers: { onLabel(key), onNext(), onPrev(), onExtend(delta), onToggleSelect(),
//   onSelectAll(), onClearSelection(), onBatch(), onRetry(), onUndo(), onHelp(), onEscape(modalOpen) }
export function bindKeyboard(handlers, { getModalOpen = () => false } = {}) {
  const onKeyDown = (event) => {
    const action = actionFromEvent(event, { modalOpen: getModalOpen() });
    if (!action) return;
    switch (action.type) {
      case "label":
        event.preventDefault();
        handlers.onLabel?.(action.key);
        break;
      case "next":
        event.preventDefault();
        handlers.onNext?.();
        break;
      case "prev":
        event.preventDefault();
        handlers.onPrev?.();
        break;
      case "extend":
        event.preventDefault();
        handlers.onExtend?.(action.delta);
        break;
      case "toggle-select":
        event.preventDefault();
        handlers.onToggleSelect?.();
        break;
      case "select-all":
        event.preventDefault();
        handlers.onSelectAll?.();
        break;
      case "batch":
        event.preventDefault();
        handlers.onBatch?.();
        break;
      case "retry":
        event.preventDefault();
        handlers.onRetry?.();
        break;
      case "undo":
        event.preventDefault();
        handlers.onUndo?.();
        break;
      case "help":
        event.preventDefault();
        handlers.onHelp?.();
        break;
      case "escape":
        handlers.onEscape?.(action.modalOpen);
        break;
      default:
        break;
    }
  };
  window.addEventListener("keydown", onKeyDown);
  return () => window.removeEventListener("keydown", onKeyDown);
}
