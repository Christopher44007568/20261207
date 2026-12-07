export function uuid(prefix = 'id') {
  const raw =
    (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function')
      ? globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 12)
      : Math.random().toString(16).slice(2, 14) + Date.now().toString(16).slice(-4);
  return `${prefix}-${raw}`;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

// HH:MM:SS.mmm (local timezone, Asia/Shanghai in the target environment).
export function fmtTime(ts) {
  if (ts == null) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

export function fmtDateTime(ts) {
  if (ts == null) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${fmtTime(ts)}`;
}

export function fmtRelative(ts, now = Date.now()) {
  if (ts == null) return '—';
  const diff = Math.max(0, now - ts);
  if (diff < 1000) return '刚刚';
  if (diff < 60_000) return `${Math.floor(diff / 1000)} 秒前`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  return `${Math.floor(diff / 3_600_000)} 小时前`;
}

export function countdown(ts, now = Date.now()) {
  if (ts == null) return '';
  const left = Math.max(0, ts - now);
  return left <= 0 ? '立即' : `${(left / 1000).toFixed(1)}s`;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function shortId(id, len = 10) {
  if (!id) return '—';
  return id.length > len ? id.slice(0, len) : id;
}

export function truncate(text, max = 48) {
  const s = String(text ?? '');
  const oneLine = s.replaceAll('\n', ' ⏎ ');
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

export function backoffDelay(attempt) {
  return Math.min(2500, Math.round(300 * Math.pow(1.8, Math.max(0, attempt - 1))));
}
