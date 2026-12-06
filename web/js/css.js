import { splitPartKey } from './schema.js';

// Build theme CSS using only :root custom properties and ::part() selectors.
// No descendant selectors are generated, so theme switching cannot reach
// internal nodes that were never exported via part/exportparts.
export function buildStylesheet(merged) {
  const lines = [':root {'];
  for (const prop of Object.keys(merged.customProps).sort()) {
    lines.push(`  ${prop}: ${merged.customProps[prop]};`);
  }
  lines.push('}');

  for (const key of Object.keys(merged.partStyles).sort()) {
    const [part, state] = splitPartKey(key);
    const selector = state
      ? `demo-app::part(${part}):${state}`
      : `demo-app::part(${part})`;
    lines.push(`${selector} {`);
    const rule = merged.partStyles[key];
    for (const prop of Object.keys(rule).sort()) {
      lines.push(`  ${prop}: ${rule[prop]};`);
    }
    lines.push('}');
  }
  return lines.join('\n') + '\n';
}
