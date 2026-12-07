const CANONICAL_VERSION = 2;
const SNAPSHOT_SCHEMA = "component-state/v2";

const CANONICAL_FIELDS = new Set([
  "schema",
  "componentId",
  "componentVersion",
  "expandedItems",
  "selectedItems",
  "drafts",
  "scrollPositions",
  "filters",
  "savedAt",
]);

const LEGACY_FIELDS = new Set([
  "version",
  "expanded",
  "selected",
  "draft",
  "scroll",
]);

export class ComponentStateError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ComponentStateError";
    this.code = code;
    this.details = details;
  }
}

export class SnapshotVersionError extends ComponentStateError {
  constructor(message, details) {
    super("snapshot-version-mismatch", message, details);
    this.name = "SnapshotVersionError";
  }
}

export class SnapshotMigrationError extends ComponentStateError {
  constructor(message, details) {
    super("snapshot-migration-failed", message, details);
    this.name = "SnapshotMigrationError";
  }
}

export class SnapshotValidationError extends ComponentStateError {
  constructor(message, details) {
    super("snapshot-invalid", message, details);
    this.name = "SnapshotValidationError";
  }
}

function clone(value) {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function uniqueIds(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set();
  const result = [];
  for (const id of value) {
    if (typeof id !== "string" && typeof id !== "number") {
      continue;
    }
    const key = `${typeof id}:${id}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(id);
    }
  }
  return result;
}

function normalizeDrafts(value) {
  if (!isRecord(value)) {
    return {};
  }
  const result = {};
  for (const [key, draft] of Object.entries(value)) {
    if (typeof draft === "string") {
      result[key] = draft;
    }
  }
  return result;
}

function normalizeScrollPositions(value) {
  if (!isRecord(value)) {
    return {};
  }
  const result = {};
  for (const [key, position] of Object.entries(value)) {
    if (typeof position === "number" && Number.isFinite(position)) {
      result[key] = { top: position, left: 0 };
      continue;
    }
    if (!isRecord(position)) {
      continue;
    }
    const top = Number(position.top);
    const left = Number(position.left);
    result[key] = {
      top: Number.isFinite(top) ? top : 0,
      left: Number.isFinite(left) ? left : 0,
    };
  }
  return result;
}

function normalizeFilters(value) {
  if (!isRecord(value)) {
    return {};
  }
  const result = {};
  for (const [key, filter] of Object.entries(value)) {
    if (typeof filter === "string" || typeof filter === "number") {
      result[key] = String(filter);
    }
  }
  return result;
}

function readVersion(snapshot) {
  const version = snapshot?.componentVersion ?? snapshot?.version;
  if (!Number.isInteger(version) || version < 1) {
    throw new SnapshotValidationError(
      "Snapshot is missing a valid component version",
      { snapshot },
    );
  }
  return version;
}

function collectUnknown(snapshot, warnings, recognized) {
  const unknown = {};
  for (const [key, value] of Object.entries(snapshot)) {
    if (recognized.has(key)) {
      continue;
    }
    unknown[key] = clone(value);
    warnings.push({
      code: "unknown-property",
      property: key,
      message: `Preserved unknown snapshot property "${key}"`,
    });
  }
  return unknown;
}

function canonicalize(snapshot, warnings, targetVersion) {
  if (!isRecord(snapshot)) {
    throw new SnapshotValidationError("Snapshot must be an object");
  }
  const unknown = collectUnknown(
    snapshot,
    warnings,
    new Set([...CANONICAL_FIELDS, ...LEGACY_FIELDS]),
  );
  const result = {
    schema:
      targetVersion === CANONICAL_VERSION
        ? SNAPSHOT_SCHEMA
        : `component-state/v${targetVersion}`,
    componentId:
      typeof snapshot.componentId === "string" && snapshot.componentId
        ? snapshot.componentId
        : "component",
    componentVersion: targetVersion,
    expandedItems: uniqueIds(
      snapshot.expandedItems ?? snapshot.expanded,
    ),
    selectedItems: uniqueIds(
      snapshot.selectedItems ?? snapshot.selected,
    ),
    drafts: normalizeDrafts(snapshot.drafts ?? snapshot.draft),
    scrollPositions: normalizeScrollPositions(
      snapshot.scrollPositions ?? snapshot.scroll,
    ),
    filters: normalizeFilters(snapshot.filters),
    savedAt:
      typeof snapshot.savedAt === "string"
        ? snapshot.savedAt
        : new Date().toISOString(),
  };
  return { ...unknown, ...result };
}

function migrateV1ToV2(snapshot) {
  return {
    ...clone(snapshot),
    schema: SNAPSHOT_SCHEMA,
    componentVersion: 2,
  };
}

export const DEFAULT_MIGRATIONS = Object.freeze({
  1: migrateV1ToV2,
});

export function migrateSnapshot(
  input,
  targetVersion = CANONICAL_VERSION,
  migrations = DEFAULT_MIGRATIONS,
) {
  if (!isRecord(input)) {
    throw new SnapshotValidationError("Snapshot must be an object");
  }
  if (!Number.isInteger(targetVersion) || targetVersion < 1) {
    throw new SnapshotValidationError("Target component version is invalid");
  }

  const sourceVersion = readVersion(input);
  if (sourceVersion > targetVersion) {
    throw new SnapshotVersionError(
      `Cannot restore version ${sourceVersion} into version ${targetVersion}`,
      { sourceVersion, targetVersion },
    );
  }

  const warnings = [];
  const sourceUnknown = collectUnknown(
    input,
    warnings,
    new Set([...CANONICAL_FIELDS, ...LEGACY_FIELDS]),
  );
  let current = clone(input);
  let version = sourceVersion;

  while (version < targetVersion) {
    const migration = migrations[version];
    if (typeof migration !== "function") {
      throw new SnapshotMigrationError(
        `No migration registered from version ${version}`,
        { version, targetVersion },
      );
    }
    try {
      current = migration(clone(current));
    } catch (error) {
      throw new SnapshotMigrationError(
        `Migration from version ${version} failed: ${error.message}`,
        { version, targetVersion, cause: error },
      );
    }
    if (!isRecord(current)) {
      throw new SnapshotMigrationError(
        `Migration from version ${version} returned an invalid snapshot`,
        { version, targetVersion },
      );
    }
    const nextVersion = current.componentVersion ?? current.version;
    if (Number.isInteger(nextVersion) && nextVersion > version) {
      version = nextVersion;
    } else {
      version += 1;
      current.componentVersion = version;
    }
  }

  current.componentVersion = targetVersion;
  const canonical = canonicalize(current, warnings, targetVersion);
  const finalUnknown = collectUnknown(
    current,
    [],
    new Set([...CANONICAL_FIELDS, ...LEGACY_FIELDS]),
  );
  return {
    snapshot: { ...sourceUnknown, ...finalUnknown, ...canonical },
    warnings,
  };
}

function parseSnapshot(input) {
  if (typeof input === "string") {
    try {
      return JSON.parse(input);
    } catch (error) {
      throw new SnapshotValidationError("Snapshot JSON is malformed", {
        cause: error,
      });
    }
  }
  return input;
}

export class ComponentStateStore {
  #componentVersion;
  #componentId;
  #migrations;
  #onWarning;
  #expandedItems = new Set();
  #selectedItems = new Set();
  #drafts = new Map();
  #scrollPositions = new Map();
  #filters = new Map();
  #unknownProperties = {};

  constructor({
    componentVersion = CANONICAL_VERSION,
    componentId = "component",
    migrations = DEFAULT_MIGRATIONS,
    onWarning = () => {},
  } = {}) {
    if (!Number.isInteger(componentVersion) || componentVersion < 1) {
      throw new SnapshotValidationError("Component version is invalid");
    }
    this.#componentVersion = componentVersion;
    this.#componentId = componentId;
    this.#migrations = migrations;
    this.#onWarning = onWarning;
  }

  get componentVersion() {
    return this.#componentVersion;
  }

  get componentId() {
    return this.#componentId;
  }

  hasExpanded(id) {
    return this.#expandedItems.has(id);
  }

  hasSelected(id) {
    return this.#selectedItems.has(id);
  }

  getDraft(key) {
    return this.#drafts.get(key) ?? "";
  }

  getScrollPosition(key) {
    return clone(this.#scrollPositions.get(key) ?? { top: 0, left: 0 });
  }

  getFilter(key) {
    return this.#filters.get(key) ?? "";
  }

  setExpanded(id, expanded) {
    if (expanded) {
      this.#expandedItems.add(id);
    } else {
      this.#expandedItems.delete(id);
    }
  }

  setSelected(id, selected) {
    if (selected) {
      this.#selectedItems.add(id);
    } else {
      this.#selectedItems.delete(id);
    }
  }

  setDraft(key, value) {
    this.#drafts.set(String(key), String(value ?? ""));
  }

  setScrollPosition(key, { top = 0, left = 0 } = {}) {
    const nextTop = Number(top);
    const nextLeft = Number(left);
    this.#scrollPositions.set(String(key), {
      top: Number.isFinite(nextTop) ? nextTop : 0,
      left: Number.isFinite(nextLeft) ? nextLeft : 0,
    });
  }

  setFilter(key, value) {
    this.#filters.set(String(key), String(value ?? ""));
  }

  replaceId(oldId, newId) {
    if (this.#expandedItems.delete(oldId)) {
      this.#expandedItems.add(newId);
    }
    if (this.#selectedItems.delete(oldId)) {
      this.#selectedItems.add(newId);
    }
    for (const key of [oldId, `item:${oldId}`, `draft:${oldId}`]) {
      if (!this.#drafts.has(key)) {
        continue;
      }
      const prefix =
        key === oldId
          ? ""
          : String(key).startsWith(`item:${oldId}`)
            ? "item:"
            : "draft:";
      const nextKey = `${prefix}${String(newId)}`;
      this.#drafts.set(nextKey, this.#drafts.get(key));
      this.#drafts.delete(key);
    }
  }

  serialize({ savedAt = new Date().toISOString() } = {}) {
    const known = {
      schema:
        this.#componentVersion === CANONICAL_VERSION
          ? SNAPSHOT_SCHEMA
          : `component-state/v${this.#componentVersion}`,
      componentId: this.#componentId,
      componentVersion: this.#componentVersion,
      expandedItems: [...this.#expandedItems],
      selectedItems: [...this.#selectedItems],
      drafts: Object.fromEntries(this.#drafts),
      scrollPositions: Object.fromEntries(
        [...this.#scrollPositions].map(([key, value]) => [key, clone(value)]),
      ),
      filters: Object.fromEntries(this.#filters),
      savedAt,
    };
    return { ...clone(this.#unknownProperties), ...known };
  }

  restore(input) {
    const previousSnapshot = this.serialize();
    const snapshot = parseSnapshot(input);
    const migrated = migrateSnapshot(
      snapshot,
      this.#componentVersion,
      this.#migrations,
    );
    const warnings = [];
    const seenWarnings = new Set();
    for (const warning of migrated.warnings) {
      const key = `${warning.code}:${warning.property ?? ""}`;
      if (!seenWarnings.has(key)) {
        seenWarnings.add(key);
        warnings.push(warning);
      }
    }

    const next = migrated.snapshot;
    const nextExpanded = new Set(next.expandedItems);
    const nextSelected = new Set(next.selectedItems);
    const nextDrafts = new Map(Object.entries(next.drafts));
    const nextScroll = new Map(
      Object.entries(next.scrollPositions).map(([key, value]) => [
        key,
        clone(value),
      ]),
    );
    const nextFilters = new Map(Object.entries(next.filters));
    const nextUnknown = collectUnknown(
      next,
      [],
      new Set([...CANONICAL_FIELDS, ...LEGACY_FIELDS]),
    );

    this.#expandedItems = nextExpanded;
    this.#selectedItems = nextSelected;
    this.#drafts = nextDrafts;
    this.#scrollPositions = nextScroll;
    this.#filters = nextFilters;
    this.#unknownProperties = nextUnknown;

    for (const warning of warnings) {
      this.#onWarning(warning);
    }
    return {
      snapshot: this.serialize({ savedAt: next.savedAt }),
      previousSnapshot,
      warnings,
    };
  }
}
