import {
  controlLabel,
  findControl,
  firstFocusable,
  highestPriority,
  liveRegions,
  nearestSameKind,
  updatedSet,
} from "./tree.js";

const REMOVAL_OPS = new Set(["remove_control", "remove_region"]);
const FAILURE_OPS = new Set(["save_failed", "filter_failed"]);

// decideFocus is the JS mirror of the Go oracle. It returns the single final
// focus decision plus the message that screen readers must announce.
export function decideFocus(step) {
  if (step.stale) {
    return {
      behavior: "stale_ignored",
      focusId: step.previousFocusId,
      regionId: undefined,
      announce: "",
      announced: false,
      stale: true,
      finalFocusCount: 0,
    };
  }

  if (FAILURE_OPS.has(step.op)) {
    const verb = step.op === "filter_failed" ? "筛选" : "保存";
    return {
      behavior: "return_trigger",
      focusId: step.triggerId,
      regionId: undefined,
      announce: `${verb}失败，焦点已返回触发操作的控件：${controlLabel(
        step.regionsBefore,
        step.triggerId,
      )}`,
      announced: true,
      finalFocusCount: 1,
    };
  }

  const updated = updatedSet(step.updatedRegions);
  const after = liveRegions(step.regionsAfter);
  const surviving = findControl(step.regionsAfter, step.previousFocusId);

  if (surviving?.focusable && updated.has(surviving.regionId)) {
    return applied("retain_original", surviving,
      `动态区域已更新，原控件仍可用，焦点保持在：${surviving.label}`);
  }

  if (REMOVAL_OPS.has(step.op)) {
    const previous = findControl(step.regionsBefore, step.previousFocusId);
    if (previous) {
      const relocated = nearestSameKind(
        step.regionsAfter,
        step.regionsBefore,
        previous,
        updated,
      );
      if (relocated) {
        return applied("nearest_same_kind", relocated,
          `原控件已被移除，焦点进入最近的同类区域控件：${relocated.label}`);
      }
    }
  }

  let region = highestPriority(after, updated);
  if (!region) {
    // The updated region was itself removed: relocate to the highest priority
    // live region instead of ever jumping to the top of the page.
    region = highestPriority(after, new Set());
  }
  const previous = findControl(step.regionsBefore, step.previousFocusId);
  const target = firstFocusable(region, previous?.kind);

  if (target?.isContainer) {
    return applied("fallback_container", target,
      `区域内暂无可聚焦控件，焦点落到区域容器：${target.label}`);
  }
  if (target) {
    return applied("priority_target", target,
      `动态区域已按业务优先级更新，焦点切换到：${target.label}`);
  }

  const fallback = findControl(step.regionsAfter, region.fallbackId);
  return {
    behavior: "fallback_container",
    focusId: fallback.id,
    regionId: region.id,
    announce: `区域内暂无可聚焦控件，焦点落到区域容器：${fallback.label}`,
    announced: true,
    finalFocusCount: 1,
  };
}

function applied(behavior, control, announce) {
  return {
    behavior,
    focusId: control.id,
    regionId: control.regionId,
    announce,
    announced: true,
    finalFocusCount: 1,
  };
}
