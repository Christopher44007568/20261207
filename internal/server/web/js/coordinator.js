export const PULL_THRESHOLD = 72;
export const MAX_PULL_DISTANCE = 124;
export const PULL_RESISTANCE = 0.62;

export const State = Object.freeze({
  IDLE: "idle",
  TRACKING: "tracking",
  PULLING: "pulling",
  REFRESHING: "refreshing",
  SUSPENDED: "suspended",
  NEEDS_RESYNC: "needs-resync",
});

export const Owner = Object.freeze({
  UNDECIDED: "undecided",
  NESTED: "nested",
  PAGE: "page",
  REFRESH: "pull-refresh",
  BLOCKED_INPUT: "blocked-input",
});

const REQUIRED_ENV = [
  "pageScrollTop",
  "nestedScrollTop",
  "nestedScrollHeight",
  "nestedClientHeight",
  "inputFocused",
  "composing",
  "target",
];

function validNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

// Validation is intentionally strict. A missing prerequisite is surfaced as
// needs-resync; the coordinator never fills in zeroes or a default target.
export function validateEnvironment(snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    return { ok: false, reason: "missing-snapshot" };
  }
  for (const key of REQUIRED_ENV) {
    if (!(key in snapshot)) return { ok: false, reason: `missing:${key}` };
  }
  for (const key of REQUIRED_ENV.slice(0, 4)) {
    if (!validNumber(snapshot[key])) return { ok: false, reason: `invalid:${key}` };
  }
  if (typeof snapshot.inputFocused !== "boolean") {
    return { ok: false, reason: "invalid:inputFocused" };
  }
  if (typeof snapshot.composing !== "boolean") {
    return { ok: false, reason: "invalid:composing" };
  }
  if (typeof snapshot.target !== "string" || !snapshot.target.trim()) {
    return { ok: false, reason: "missing:target" };
  }
  if (snapshot.nestedScrollTop > snapshot.nestedScrollHeight - snapshot.nestedClientHeight) {
    return { ok: false, reason: "invalid:nestedScrollTop" };
  }
  return { ok: true };
}

export function nestedAtTop(environment) {
  return environment.nestedScrollTop <= 0.5;
}

export function nestedAtBottom(environment) {
  const max = Math.max(0, environment.nestedScrollHeight - environment.nestedClientHeight);
  return environment.nestedScrollTop >= max - 0.5;
}

/**
 * The explicit boundary rule used by both the gesture and the UI.
 * Downward drag: nested list first, then page, then pull-to-refresh. Pull is
 * allowed only when both scroll containers are at their top edge and no text
 * input owns the gesture.
 * Upward drag: nested list first, then the page.
 */
export function resolveOwner(environment, direction, state = State.IDLE) {
  if (state === State.REFRESHING || state === State.SUSPENDED || state === State.NEEDS_RESYNC) {
    return { owner: Owner.NESTED, reason: `state:${state}` };
  }
  if (direction > 0) {
    if (!nestedAtTop(environment)) {
      return { owner: Owner.NESTED, reason: "nested-not-at-top" };
    }
    if (environment.pageScrollTop > 0.5) {
      return { owner: Owner.PAGE, reason: "page-not-at-top" };
    }
    if (environment.inputFocused || environment.composing) {
      return { owner: Owner.BLOCKED_INPUT, reason: "input-owns-drag" };
    }
    return { owner: Owner.REFRESH, reason: "both-at-top-no-input" };
  }
  if (direction < 0) {
    if (!nestedAtBottom(environment)) {
      return { owner: Owner.NESTED, reason: "nested-can-scroll-up" };
    }
    return { owner: Owner.PAGE, reason: "nested-at-bottom" };
  }
  return { owner: Owner.UNDECIDED, reason: "no-direction" };
}

export function resistedDistance(rawDistance) {
  if (rawDistance <= 0) return 0;
  return Math.min(MAX_PULL_DISTANCE, rawDistance * PULL_RESISTANCE);
}
