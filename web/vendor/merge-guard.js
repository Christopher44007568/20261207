/**
 * 两处同时改动同一异步环节文档时的合并保护：
 * 后台合并只能覆盖未被本地编辑（dirty）的字段，
 * 正在编辑的字段被保留并登记为冲突，绝不被静默挤掉。
 *
 * @template {Record<string, unknown>} T
 */
export class MergeGuard {
  /**
   * @param {Object} options
   * @param {T} options.initial 初始文档
   * @param {(conflict: MergeConflict<T>) => T | null} [options.onConflict]
   *        自定义冲突解决；返回 null 表示保留本地值（默认）。
   */
  constructor({ initial, onConflict }) {
    /** @type {T} 本地当前文档（含编辑中内容） */
    this.doc = structuredClone(initial);
    /** @type {T} 最近一次已同步的基线版本 */
    this.base = structuredClone(initial);
    /** @type {Set<string>} 本地正在编辑的字段路径 */
    this.dirty = new Set();
    /** @type {MergeConflict<T>[]} */
    this.conflicts = [];
    this.onConflict = onConflict ?? null;
  }

  /**
   * 标记用户正在编辑某字段（编辑开始/每次输入时调用）。
   * @param {keyof T & string} field
   * @param {unknown} value
   */
  localEdit(field, value) {
    this.dirty.add(field);
    this.doc[field] = value;
    return this.doc;
  }

  /**
   * 本地保存成功：清掉 dirty 并推进基线。
   * @param {Partial<T>} [saved]
   */
  localCommit(saved) {
    const next = saved ? { ...this.doc, ...saved } : this.doc;
    this.doc = structuredClone(next);
    this.base = structuredClone(next);
    this.dirty.clear();
    return this.doc;
  }

  /**
   * 后台到达的合并版本。dirty 字段受保护，其余字段采用后台值。
   * @param {Partial<T>} incoming
   * @returns {{merged: T, conflicts: MergeConflict<T>[]}}
   */
  backgroundMerge(incoming) {
    const newConflicts = [];
    const merged = /** @type {T} */ (structuredClone(this.doc));
    for (const [field, remoteValue] of Object.entries(incoming)) {
      const isDirty = this.dirty.has(field);
      const remoteChanged = !deepEqual(this.base[field], remoteValue);
      if (isDirty && remoteChanged && !deepEqual(this.doc[field], remoteValue)) {
        /** @type {MergeConflict<T>} */
        const conflict = {
          field,
          localValue: this.doc[field],
          remoteValue,
          baseValue: this.base[field],
          resolution: 'kept-local',
        };
        const resolved = this.onConflict ? this.onConflict(conflict) : null;
        if (resolved && field in resolved) {
          merged[field] = resolved[field];
          conflict.resolution = 'custom';
        } else {
          merged[field] = this.doc[field];
        }
        this.conflicts.push(conflict);
        newConflicts.push(conflict);
      } else if (!isDirty) {
        merged[field] = remoteValue;
      }
    }
    this.doc = merged;
    // 基线只推进无冲突字段，冲突字段保持原基线，等待用户处理。
    const nextBase = /** @type {T} */ (structuredClone(this.base));
    for (const [field, remoteValue] of Object.entries(incoming)) {
      if (!this.dirty.has(field)) nextBase[field] = remoteValue;
    }
    this.base = nextBase;
    return { merged: this.doc, conflicts: newConflicts };
  }

  /**
   * 用户显式采用后台版本解决某个冲突。
   * @param {keyof T & string} field
   */
  resolveWithRemote(field) {
    const conflict = [...this.conflicts].reverse().find((c) => c.field === field);
    if (!conflict) return this.doc;
    this.doc[field] = conflict.remoteValue;
    this.base[field] = conflict.remoteValue;
    this.dirty.delete(field);
    conflict.resolution = 'accepted-remote';
    return this.doc;
  }
}

/**
 * @template {Record<string, unknown>} T
 * @typedef {Object} MergeConflict
 * @property {string} field
 * @property {unknown} localValue
 * @property {unknown} remoteValue
 * @property {unknown} baseValue
 * @property {'kept-local'|'accepted-remote'|'custom'} resolution
 */

/**
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a && b && typeof a === 'object') {
    if (Array.isArray(a) || Array.isArray(b)) {
      return (
        Array.isArray(a) &&
        Array.isArray(b) &&
        a.length === b.length &&
        a.every((item, i) => deepEqual(item, b[i]))
      );
    }
    const ra = /** @type {Record<string, unknown>} */ (a);
    const rb = /** @type {Record<string, unknown>} */ (b);
    const ka = Object.keys(ra);
    const kb = Object.keys(rb);
    return ka.length === kb.length && ka.every((k) => deepEqual(ra[k], rb[k]));
  }
  return false;
}
