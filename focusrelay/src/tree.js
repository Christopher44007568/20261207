// Pure tree helpers shared by the decision engine and the DOM adapter.

export function liveRegions(regions) {
  return regions.filter((region) => !region.removed);
}

export function findRegion(regions, regionId) {
  return regions.find((region) => region.id === regionId);
}

export function findControl(regions, controlId) {
  for (const region of regions) {
    const control = region.controls?.find((item) => item.id === controlId);
    if (control) {
      return control;
    }
  }
  return undefined;
}

export function controlLabel(regions, controlId) {
  return findControl(regions, controlId)?.label ?? controlId;
}

export function updatedSet(regionIds) {
  return new Set(regionIds);
}

export function highestPriority(regions, updated) {
  const candidates = regions.filter(
    (region) => updated.size === 0 || updated.has(region.id),
  );
  candidates.sort((a, b) => {
    if (a.priority !== b.priority) {
      return a.priority - b.priority;
    }
    return a.order - b.order;
  });
  return candidates[0];
}

export function firstFocusable(region, preferredKind) {
  if (preferredKind) {
    const preferred = region.controls?.find(
      (control) => control.focusable && control.kind === preferredKind,
    );
    if (preferred) {
      return preferred;
    }
  }
  return region.controls?.find((control) => control.focusable);
}

// Closest live region by display order that still offers the removed control's
// kind. The anchor order comes from the before-snapshot so removed regions
// still produce a sensible distance.
export function nearestSameKind(afterRegions, beforeRegions, previousControl, updated) {
  const anchorRegion =
    findRegion(beforeRegions, previousControl.regionId) ??
    findRegion(afterRegions, previousControl.regionId);
  const anchorLive = Boolean(findRegion(liveRegions(afterRegions), previousControl.regionId));
  const candidates = [];
  for (const region of liveRegions(afterRegions)) {
    if (anchorLive && !updated.has(region.id)) {
      continue;
    }
    for (const control of region.controls ?? []) {
      if (control.focusable && control.kind === previousControl.kind) {
        candidates.push({
          control,
          distance: Math.abs(region.order - anchorRegion.order),
          order: region.order,
        });
      }
    }
  }
  candidates.sort((a, b) => {
    if (a.distance !== b.distance) {
      return a.distance - b.distance;
    }
    return a.order - b.order;
  });
  return candidates[0]?.control;
}
