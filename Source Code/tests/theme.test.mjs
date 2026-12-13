import test from 'node:test';
import assert from 'node:assert/strict';
import { contrast, inkFor, customVars, cleanColors, applyTheme, PRESETS } from '../src/theme.js';

test('contrast ratios and readable ink colors', () => {
  assert.ok(Math.abs(contrast('#000000', '#ffffff') - 21) < 0.01);
  assert.ok(contrast('#ffffff', '#ffffff') < 1.01);
  assert.equal(inkFor('#ffffff'), '#0b0f14');
  assert.equal(inkFor('#0b0f14'), '#ffffff');
});

test('every preset is readable', () => {
  for (const [name, c] of Object.entries(PRESETS)) {
    assert.ok(contrast(c.text, c.bg) >= 4.5, name + ' text');
    assert.ok(contrast(c.accent, c.bg) >= 3, name + ' accent');
  }
});

test('invalid colors fall back instead of producing broken CSS', () => {
  assert.deepEqual(cleanColors({ bg: 'red', text: '#12', accent: '#00ff00' }), { ...PRESETS.Violet, accent: '#00ff00' });
  assert.equal(customVars(PRESETS.Paper).scheme, 'light');
  assert.equal(customVars(PRESETS.Violet).scheme, 'dark');
  assert.equal(customVars({ ...PRESETS.Violet, accent: '#ffffff' }).vars['--accent-ink'], '#0b0f14');
});

test('applying a theme sets and clears CSS variables', () => {
  const store = {};
  const root = { dataset: {}, style: { setProperty: (k, v) => (store[k] = v), removeProperty: (k) => delete store[k], colorScheme: '' } };
  applyTheme('custom', PRESETS.Forest, root);
  assert.equal(root.dataset.theme, 'custom');
  assert.equal(store['--bg'], '#101a15');
  assert.equal(root.style.colorScheme, 'dark');
  applyTheme('light', PRESETS.Forest, root);
  assert.equal(root.dataset.theme, 'light');
  assert.equal(Object.keys(store).length, 0);
  applyTheme('bogus', null, root);
  assert.equal(root.dataset.theme, 'dark');
});
