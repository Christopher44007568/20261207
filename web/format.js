export const pages = {
  catalog: {
    id: "catalog",
    name: "商品陈列",
    eyebrow: "CATALOG / PDP",
    accent: "热销单品",
    pointer: "查看详情",
    keyboard: "加入收藏",
  },
  checkout: {
    id: "checkout",
    name: "结算流程",
    eyebrow: "CHECKOUT / PAY",
    accent: "订单确认",
    pointer: "确认付款",
    keyboard: "应用优惠码",
  },
};

export function escapeHTML(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function sampleInfo(sample, unit = "", kind = "value") {
  if (!sample || !sample.sampled) {
    return {
      value: null,
      text: "未采样",
      detail: sample?.reason || "观测器无信号",
      className: "unsampled",
      isZero: false,
    };
  }
  const number = Number(sample.value);
  if (!Number.isFinite(number)) {
    return {
      value: null,
      text: "未采样",
      detail: "数值不可用",
      className: "unsampled",
      isZero: false,
    };
  }
  const resolvedUnit = sample.unit ?? unit;
  const text =
    resolvedUnit === "ms"
      ? `${formatNumber(number, number < 10 ? 1 : 0)} ms`
      : kind === "score"
        ? formatNumber(number, 3)
        : formatNumber(number, 1);
  return {
    value: number,
    text,
    detail: number === 0 ? "真实 0 · 已采样" : "已采样的有效数值",
    className: number === 0 ? "zero" : "measured",
    isZero: true,
  };
}

export function formatNumber(value, digits) {
  return Number(value).toLocaleString("zh-CN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatClock(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  return date.toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 2,
  });
}

export function formatDelay(milliseconds) {
  return milliseconds >= 1000
    ? `${formatNumber(milliseconds / 1000, milliseconds % 1000 ? 1 : 0)} s`
    : `${milliseconds} ms`;
}

export function shortSession(id) {
  if (!id) return "未建立";
  const fragment = id.replace("sess-", "").slice(0, 8);
  return `S-${fragment.toUpperCase()}`;
}

export function shortInteraction(id) {
  return `#${String(id).split("-").pop()?.slice(0, 5).toUpperCase()}`;
}

export function resultSpan(result) {
  if (!result) return 1;
  const phases = result.render?.phases || [];
  const maxPhase = phases.reduce(
    (max, phase) => Math.max(max, (phase.startMs || 0) + (phase.durationMs || 0)),
    0,
  );
  const paint = result.render?.inputToPaintMs?.value || 0;
  const longTaskEnd = (result.longTask?.startedAtMs || 0) + (result.longTask?.durationMs?.value || 0);
  return Math.max(paint, maxPhase, longTaskEnd, 40);
}

export function clampPercent(value, total) {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.min(100, Math.max(0, (value / total) * 100));
}

export function statusLabel(record) {
  if (record.status === "capturing") return "采集中";
  if (record.status === "awaiting_confirmation") return record.pinned ? "已固定 · 待确认" : "待确认";
  if (record.status === "confirmed") return "已完成";
  if (record.status === "canceled") return "已取消";
  if (record.status === "superseded") return "旧轮已释放";
  if (record.status === "error") return "采样失败";
  return "已隔离";
}

export function metricTone(sample) {
  if (!sample?.sampled) return "missing";
  if ((sample.value ?? 0) === 0) return "zero";
  return "measured";
}
