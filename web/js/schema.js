// Single source of truth for the browser-side allow-lists. These mirror
// internal/theme/schema.go exactly; a theme that passes here also passes the
// Go handler, so unexposed parts can never be smuggled through the editor.

export const STATES = ['', 'hover', 'focus', 'disabled'];

export const PARTS = {
  button: ['', 'hover', 'focus', 'disabled'],
  input: ['', 'hover', 'focus', 'disabled'],
  'input-label': [''],
  'popup-panel': ['', 'hover'],
  'popup-button': ['', 'hover', 'focus', 'disabled'],
  shell: [''],
};

export const PART_PROPS = [
  'background-color',
  'border-color',
  'border-radius',
  'color',
  'padding',
];

export const CUSTOM_PROPS = [
  '--accent',
  '--accent-strong',
  '--surface',
  '--text',
  '--radius',
  '--gap',
];

export const DEFAULT_THEME = Object.freeze({
  name: 'default',
  partStyles: {
    button: {
      'background-color': 'var(--accent)',
      color: '#ffffff',
      'border-color': 'var(--accent-strong)',
      'border-radius': 'var(--radius)',
      padding: '0.5em 1em',
    },
    input: {
      'background-color': 'var(--surface)',
      color: 'var(--text)',
      'border-color': 'var(--accent)',
      'border-radius': 'var(--radius)',
      padding: '0.45em 0.6em',
    },
    'input-label': { color: 'var(--text)' },
    'popup-panel': {
      'background-color': 'var(--surface)',
      color: 'var(--text)',
      'border-color': 'var(--accent)',
      'border-radius': 'var(--radius)',
      padding: 'var(--gap)',
    },
    'popup-button': {
      'background-color': 'var(--surface)',
      color: 'var(--text)',
      'border-color': 'var(--accent)',
      'border-radius': 'var(--radius)',
      padding: '0.4em 0.8em',
    },
    shell: {
      'background-color': 'var(--surface)',
      color: 'var(--text)',
      'border-radius': 'var(--radius)',
      padding: 'var(--gap)',
    },
  },
  customProps: {
    '--accent': '#2563eb',
    '--accent-strong': '#1d4ed8',
    '--surface': '#ffffff',
    '--text': '#111827',
    '--radius': '8px',
    '--gap': '12px',
  },
});

export function splitPartKey(key) {
  const idx = key.indexOf(':');
  return idx === -1 ? [key, ''] : [key.slice(0, idx), key.slice(idx + 1)];
}

export function partStateKey(part, state) {
  return state === '' ? part : `${part}:${state}`;
}

export function cloneTheme(theme) {
  return {
    name: theme.name,
    partStyles: Object.fromEntries(
      Object.entries(theme.partStyles ?? {}).map(([key, rule]) => [key, { ...rule }]),
    ),
    customProps: { ...(theme.customProps ?? {}) },
  };
}
