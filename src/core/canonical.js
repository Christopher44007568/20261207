// 稳定序列化：对象键排序，保证 {a:1,b:2} 与 {b:2,a:1} 生成相同缓存键。
// 支持普通对象、数组、字符串、数字、布尔、null/undefined。

/**
 * @param {unknown} value
 * @returns {string}
 */
export function stableStringify(value) {
  return stringifyValue(value);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function stringifyValue(value) {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  const type = typeof value;
  if (type === 'string') return JSON.stringify(value);
  if (type === 'number' || type === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return '[' + value.map(stringifyValue).join(',') + ']';
  }
  if (type === 'object') {
    const record = /** @type {Record<string, unknown>} */ (value);
    const keys = Object.keys(record).sort();
    const parts = keys.map(
      (key) => JSON.stringify(key) + ':' + stringifyValue(record[key]),
    );
    return '{' + parts.join(',') + '}';
  }
  throw new TypeError('不支持的缓存键类型: ' + type);
}

/**
 * 计算 FNV-1a 32 位哈希，用于生成紧凑的缓存 id。
 * @param {string} text
 * @returns {string}
 */
export function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * 语义化版本比较：返回 -1 / 0 / 1。
 * 支持 "1.2.3" 形式，缺位补 0；非数字段按字符串比较。
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareVersions(a, b) {
  const pa = String(a).split('.');
  const pb = String(b).split('.');
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const sa = pa[i] ?? '0';
    const sb = pb[i] ?? '0';
    const na = Number(sa);
    const nb = Number(sb);
    let cmp;
    if (!Number.isNaN(na) && !Number.isNaN(nb)) {
      cmp = na === nb ? 0 : na < nb ? -1 : 1;
    } else {
      cmp = sa === sb ? 0 : sa < sb ? -1 : 1;
    }
    if (cmp !== 0) return cmp;
  }
  return 0;
}
