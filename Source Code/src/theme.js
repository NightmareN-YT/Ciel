// Themes: "dark" and "light" are defined in styles.css; "custom" builds the same variables from
// four colors you pick (background, text, accent, thinking) and derives the rest.
const HEX = /^#[0-9a-f]{6}$/i;

export const PRESETS = {
  Violet: { bg: '#1b1626', text: '#ece7f5', accent: '#b48cff', think: '#e0b36a' },
  Midnight: { bg: '#0f1420', text: '#e6ebf5', accent: '#6aa8ff', think: '#e3b866' },
  Forest: { bg: '#101a15', text: '#e4efe7', accent: '#5fd39a', think: '#d8b45a' },
  Paper: { bg: '#faf7f2', text: '#2b2824', accent: '#b5502b', think: '#8a6414' },
};

const luminance = (h) => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

// WCAG contrast ratio between two #rrggbb colors (1 to 21).
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Text color that is readable on top of `bg` (used for text on accent-colored buttons).
export const inkFor = (bg) => (contrast(bg, '#ffffff') >= contrast(bg, '#0b0f14') ? '#ffffff' : '#0b0f14');

export const cleanColors = (c = {}) => {
  const out = {};
  for (const k of Object.keys(PRESETS.Violet)) out[k] = HEX.test(c[k] || '') ? c[k] : PRESETS.Violet[k];
  return out;
};

// CSS variables for a custom theme.
export function customVars(colors) {
  const c = cleanColors(colors);
  const dark = luminance(c.bg) < 0.4;
  return {
    scheme: dark ? 'dark' : 'light',
    vars: {
      '--bg': c.bg,
      '--text': c.text,
      '--accent': c.accent,
      '--think': c.think,
      '--accent-ink': inkFor(c.accent),
      '--panel': `color-mix(in srgb, ${c.bg}, ${c.text} 6%)`,
      '--raised': `color-mix(in srgb, ${c.bg}, ${c.text} 12%)`,
      '--line': `color-mix(in srgb, ${c.bg}, ${c.text} 22%)`,
      '--muted': `color-mix(in srgb, ${c.text}, ${c.bg} 42%)`,
      '--code-bg': `color-mix(in srgb, ${c.bg}, ${dark ? '#000000' : c.text} ${dark ? 30 : 4}%)`,
      '--danger': dark ? '#e07a7a' : '#c23b3b',
      '--ok': dark ? '#6fcf97' : '#1b8a4b',
    },
  };
}

const VAR_NAMES = ['--bg', '--text', '--accent', '--think', '--accent-ink', '--panel', '--raised', '--line', '--muted', '--code-bg', '--danger', '--ok'];

export function applyTheme(theme, colors, root = document.documentElement) {
  const t = theme === 'light' || theme === 'custom' ? theme : 'dark';
  root.dataset.theme = t;
  for (const v of VAR_NAMES) root.style.removeProperty(v);
  root.style.colorScheme = '';
  if (t === 'custom') {
    const { vars, scheme } = customVars(colors);
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
    root.style.colorScheme = scheme;
  }
  try { localStorage.setItem('ciel-theme', JSON.stringify({ theme: t, colors })); } catch {}
}

// Called before the first paint so a light or custom theme doesn't flash dark on startup.
export function applySavedTheme() {
  try {
    const t = JSON.parse(localStorage.getItem('ciel-theme'));
    if (t) applyTheme(t.theme, t.colors);
  } catch {}
}
