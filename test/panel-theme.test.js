import assert from 'node:assert/strict';
import test from 'node:test';
import { choosePanelSurface, createPanelTheme } from '../panel-theme.js';

test('keeps a readable glass tint and fixes faint light or dark themes without theme-specific tokens', () => {
  assert.equal(choosePanelSurface([0, 0, 0], [255, 255, 255, 56]), null);
  assert.deepEqual(choosePanelSurface([51, 41, 54], [240, 235, 235, 8]), [248, 247, 244]);
  assert.deepEqual(choosePanelSurface([230, 230, 240], [240, 235, 235, 230]), [24, 25, 28]);
  assert.deepEqual(choosePanelSurface([120, 120, 120], null), [0, 0, 0]);
});

test('unchanged resolved theme tokens reuse the palette and its canvas', () => {
  const values = { '--SmartThemeBodyColor': '#000', '--SmartThemeBlurTintColor': 'thin' };
  let reads = 0;
  const writes = [];
  const canvas = { clearRect() {}, fillRect() {}, getImageData() { reads++; return { data: this.fillStyle === '#000' ? [0,0,0,255] : [255,255,255,this.fillStyle === 'thin' ? 8 : 56] }; } };
  const doc = { body: {}, createElement: () => ({ getContext: () => canvas }), defaultView: { CSS: { supports: () => true }, getComputedStyle: () => ({ getPropertyValue: name => values[name] }) } };
  const refresh = createPanelTheme(doc, { setProperty: (...x) => writes.push(x), removeProperty: (...x) => writes.push(x) });
  refresh(); refresh(); refresh();
  assert.equal(reads, 2);
  values['--SmartThemeBlurTintColor'] = 'glass';
  refresh();
  assert.deepEqual(writes, [['--th-panel-auto-surface', 'rgb(248, 247, 244)'], ['--th-panel-auto-surface']]);
});
