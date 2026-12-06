import { cloneTheme, DEFAULT_THEME } from './schema.js';

// Merge an overlay on top of the default theme. Missing declarations keep the
// component default, which is how unsupported styles fall back safely.
export function mergeTheme(overlay) {
  const merged = cloneTheme(DEFAULT_THEME);
  if (overlay?.name) merged.name = overlay.name;
  for (const [key, rule] of Object.entries(overlay?.partStyles ?? {})) {
    merged.partStyles[key] = { ...(merged.partStyles[key] ?? {}), ...rule };
  }
  Object.assign(merged.customProps, overlay?.customProps ?? {});
  return merged;
}
