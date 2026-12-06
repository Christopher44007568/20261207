import {
  CUSTOM_PROPS,
  PART_PROPS,
  PARTS,
  splitPartKey,
} from './schema.js';

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const VAR_REF = /^var\(--[a-z0-9-]+(?:,\s*(?:#[0-9a-fA-F]{3,6}|[a-z]+))?\)$/;
const LENGTH = /^(?:0|0?\.\d+|\d+(?:\.\d+)?)(?:px|em|rem|%)$/;
const PADDING =
  /^(?:0|0?\.\d+|\d+(?:\.\d+)?(?:px|em|rem))(?:\s+(?:0|0?\.\d+|\d+(?:\.\d+)?(?:px|em|rem))){0,3}$/;
const BLOCKER = /[;{}]/;
const CUSTOM_NAME = /^--[a-z0-9-]+$/;

function validDeclaration(prop, value) {
  const v = String(value ?? '').trim();
  if (!v || BLOCKER.test(v)) return false;
  if (VAR_REF.test(v)) return true;
  switch (prop) {
    case 'background-color':
    case 'border-color':
    case 'color':
      return HEX.test(v);
    case 'border-radius':
      return LENGTH.test(v);
    case 'padding':
      return PADDING.test(v);
    default:
      return false;
  }
}

function validCustomValue(prop, value) {
  const v = String(value ?? '').trim();
  if (!v || BLOCKER.test(v)) return false;
  if (prop.endsWith('radius') || prop === '--gap') return LENGTH.test(v);
  return HEX.test(v);
}

// Returns an array of {path, code, message}. Empty means the theme only
// touches exposed parts and allow-listed custom properties.
export function validateTheme(theme) {
  const issues = [];
  if (!theme || typeof theme.name !== 'string' || !theme.name.trim()) {
    issues.push({ path: 'name', code: 'required', message: 'theme name is required' });
  }

  for (const [key, rule] of Object.entries(theme?.partStyles ?? {})) {
    const [part, state] = splitPartKey(key);
    const allowedStates = PARTS[part];
    if (!allowedStates) {
      issues.push({
        path: `partStyles.${key}`,
        code: 'part_not_exposed',
        message: 'part is not exposed by any component and cannot be overridden',
      });
      continue;
    }
    if (!allowedStates.includes(state)) {
      issues.push({
        path: `partStyles.${key}`,
        code: 'state_not_supported',
        message: 'the exposed part does not support this state',
      });
      continue;
    }
    for (const [prop, value] of Object.entries(rule ?? {})) {
      const path = `partStyles.${key}.${prop}`;
      if (!PART_PROPS.includes(prop)) {
        issues.push({
          path,
          code: 'property_not_allowed',
          message: 'CSS property is not in the allow-list for exposed parts',
        });
        continue;
      }
      if (!validDeclaration(prop, value)) {
        issues.push({
          path,
          code: 'value_invalid',
          message: 'value must be an allow-listed color, length, padding or var() reference',
        });
      }
    }
  }

  for (const [prop, value] of Object.entries(theme?.customProps ?? {})) {
    const path = `customProps.${prop}`;
    if (!CUSTOM_NAME.test(prop) || !CUSTOM_PROPS.includes(prop)) {
      issues.push({
        path,
        code: 'custom_property_not_exposed',
        message: 'only custom properties consumed by components may be set',
      });
      continue;
    }
    if (!validCustomValue(prop, value)) {
      issues.push({
        path,
        code: 'value_invalid',
        message: 'custom property value failed allow-list validation',
      });
    }
  }
  return issues;
}
