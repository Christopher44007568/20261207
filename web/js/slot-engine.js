// Pure slot resolution and layout-diff engine.
// No DOM globals are touched here; all node operations go through the adapter
// so the same code runs in the browser and under the Node test harness.

export const HOST_FOCUS_ATTR = 'data-focus-id';
export const SLOT_ATTR = 'slot';
export const SLOT_PART_ATTR = 'data-slot-part';

// resolveLayers chooses the effective layer per slot. Layers are tried from
// highest number downward; the first layer that supplies a slot wins. Empty
// layers fall through so fallback content shows until content is provided.
export function resolveLayers(declaredSlots, layers) {
  const sorted = [...layers].sort((a, b) => b.layer - a.layer);
  const effective = {};
  for (const slotName of declaredSlots) {
    let chosen = null;
    for (const layerEntry of sorted) {
      const piece = layerEntry.content && layerEntry.content[slotName];
      if (piece && (!piece.text || piece.text.trim() !== '')) {
        chosen = { slotName, layer: layerEntry.layer, piece };
        break;
      }
    }
    effective[slotName] = chosen;
  }
  return effective;
}

// buildLayout produces the desired render plan for the host. Slots without
// supplied content are marked fallback; missing named slots are recorded but
// never block the other slots from rendering.
export function buildLayout(declaredSlots, layers, fallbacks, unknownSlotNames = []) {
  const effective = resolveLayers(declaredSlots, layers);
  const parts = declaredSlots.map((slotName) => {
    const hit = effective[slotName];
    if (hit) {
      return {
        slotName,
        mode: 'content',
        layer: hit.layer,
        text: hit.piece.text,
        focusId: hit.piece.focusId || `focus-${slotName}-${hit.layer}`,
      };
    }
    return {
      slotName,
      mode: 'fallback',
      layer: 0,
      text: fallbacks[slotName] || '',
      focusId: `focus-${slotName}-fallback`,
    };
  });
  return {
    parts,
    missing: unknownSlotNames.map((slotName) => ({
      slotName,
      reason: 'missing_named_slot',
    })),
  };
}

function partKey(part) {
  return `${part.slotName}:${part.mode}:${part.mode === 'content' ? part.layer : 0}`;
}

// diffLayout compares the previous render plan with the next one and returns
// only the parts that actually changed. Unchanged parts are intentionally
// omitted so their DOM nodes (and focus/selection) are left untouched.
export function diffLayout(prevParts, nextParts) {
  const prevBySlot = new Map();
  for (const part of prevParts || []) {
    prevBySlot.set(part.slotName, part);
  }
  const changes = [];
  for (const part of nextParts) {
    const prev = prevBySlot.get(part.slotName);
    if (!prev || partKey(prev) !== partKey(part) || prev.text !== part.text) {
      changes.push(part);
    }
  }
  return changes;
}
