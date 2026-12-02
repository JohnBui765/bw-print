// Tests for js/engine/roles.js and js/engine/rules.js: role decisions on
// hand-made records, and the black-and-white treatment each role gets.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assignRoles } from '../js/engine/roles.js';
import { decide } from '../js/engine/rules.js';
import { analysePath, addToPath, newPath } from '../js/engine/paths.js';
import { DEFAULT_SETTINGS } from '../js/engine/config.js';
import { IDENTITY } from '../js/engine/geometry.js';

const PAGE = [0, 0, 595, 842];
let order = 0;

function pathOf(build) {
  const path = newPath();
  build((op, ...operands) => addToPath(path, op, operands));
  return path;
}

function fill(rgb, build, extra = {}) {
  const shape = analysePath(pathOf(build), IDENTITY, true);
  const area = (shape.box[2] - shape.box[0]) * (shape.box[3] - shape.box[1]);
  return {
    key: `page#${order}`, order: order++, kind: 'fill', op: 'f', box: shape.box, area, shape, scale: 1,
    fill: { rgb, originalRgb: rgb, alpha: 1, pattern: null, invisible: false }, stroke: null, ...extra,
  };
}

function rect(rgb, x, y, w, h, extra) {
  return fill(rgb, (add) => add('re', x, y, w, h), extra);
}

function text(x, y, width, size = 11, rgb = [0, 0, 0]) {
  const box = [x, y - 0.2 * size, x + width, y + 0.8 * size];
  return {
    key: `page#${order}`, order: order++, kind: 'text', box, area: width * size, fontHeight: size, baselineY: y,
    renderMode: 0, invisibleText: false, scale: 1, fill: { rgb, originalRgb: rgb, alpha: 1, pattern: null, invisible: false },
  };
}

const TEAL = [0.05, 0.45, 0.5];
const BLUE = [0.2, 0.4, 0.8];

test('a thin full-width rule is a line, not a box', () => {
  const rule = rect(BLUE, 40, 600, 515, 0.75);
  assignRoles([rule], PAGE);
  assert.equal(rule.role, 'line');
});

test('a full-width band with text on it is a box; white is background', () => {
  const band = rect(TEAL, 0, 760, 595, 60);
  const title = text(40, 780, 300, 24, [1, 1, 1]);
  const page = rect([1, 1, 1], 0, 0, 595, 842);
  assignRoles([page, band, title], PAGE);
  assert.equal(band.role, 'box');
  assert.equal(page.role, 'background');
});

test('a rounded callout with text is a box, never a chart', () => {
  const callout = fill([1, 0.95, 0.8], (add) => {
    add('m', 48, 540); add('l', 332, 540); add('c', 336, 540, 340, 544, 340, 548);
    add('l', 340, 592); add('c', 340, 596, 336, 600, 332, 600); add('l', 48, 600);
    add('c', 44, 600, 40, 596, 40, 592); add('l', 40, 548); add('c', 40, 544, 44, 540, 48, 540); add('h');
  });
  const words = text(52, 560, 250);
  assignRoles([callout, words], PAGE);
  assert.equal(callout.shape.isRoundedRectangle, true);
  assert.equal(callout.role, 'box');
});

test('a highlight hugs one line of text; a round badge is a mark', () => {
  const highlight = rect([1, 0.9, 0.2], 38, 626, 64, 15);
  const word = text(40, 630, 60);
  const badge = fill(BLUE, (add) => { add('m', 389, 504); add('c', 389, 509, 385, 513, 380, 513); add('c', 375, 513, 371, 509, 371, 504); add('c', 371, 499, 375, 495, 380, 495); add('c', 385, 495, 389, 499, 389, 504); add('h'); });
  const number = text(377, 500, 6);
  assignRoles([highlight, word, badge, number], PAGE);
  assert.equal(highlight.role, 'highlight');
  assert.equal(badge.role, 'box'); // has text on it: white with an outline
  assert.equal(decide(badge, DEFAULT_SETTINGS).fill, 1);
});

test('pie wedges are chart fills, and so are legend swatches that share their colours', () => {
  const colours = [[0.26, 0.52, 0.96], [0.92, 0.26, 0.21]];
  const wedges = colours.map((rgb, index) => fill(rgb, (add) => {
    add('m', 160, 640); add('l', 160, 730);
    add('c', 210, 730, 250, 690, 250, 640 - index * 10); add('h');
  }));
  const swatches = colours.map((rgb, index) => rect(rgb, 290, 700 - index * 20, 10, 10));
  const labels = colours.map((_, index) => text(306, 701 - index * 20, 40, 10));
  assignRoles([...wedges, ...swatches, ...labels], PAGE);
  for (const record of [...wedges, ...swatches]) assert.equal(record.role, 'chart');
});

test('striped table rows made of separate cells are stripes', () => {
  const cells = [];
  for (const y of [650, 606]) cells.push(rect([0.9, 0.95, 1], 40, y, 280, 22), rect([0.9, 0.95, 1], 320, y, 235, 22));
  const words = [text(48, 657, 60), text(48, 613, 60)];
  assignRoles([...cells, ...words], PAGE);
  for (const cell of cells) assert.equal(cell.role, 'stripe');
});

test('small icons are marks; a thick accent bar is a line', () => {
  const bullet = rect([0.9, 0.2, 0.3], 43, 501, 6, 6);
  const accent = rect([0.95, 0.6, 0.1], 40, 540, 4, 60);
  assignRoles([bullet, accent], PAGE);
  assert.equal(bullet.role, 'mark');
  assert.equal(accent.role, 'line');
});

test('photocopy rules: boxes get a border, thin lines get thickened', () => {
  const band = rect(TEAL, 0, 760, 595, 60);
  const hairline = rect(BLUE, 40, 567, 85, 0.3);
  assignRoles([band, text(40, 780, 300), hairline], PAGE);
  const box = decide(band, DEFAULT_SETTINGS);
  assert.deepEqual([box.fill, box.stroke, box.paint, box.strokeWidth], [1, 0, 'B', 0.6]);
  const line = decide(hairline, DEFAULT_SETTINGS);
  assert.equal(line.fill, 0);
  assert.equal(line.paint, 'B');
  assert.ok(Math.abs(line.strokeWidth - 0.2) < 1e-6, 'stroke adds the missing 0.2 pt');
});

test('text rules: photocopy makes all text black; greyscale lifts light text to 70%', () => {
  const light = text(40, 684, 200, 11, [0.7, 0.7, 0.7]);
  const red = text(40, 700, 200, 11, [0.85, 0.3, 0.1]);
  assignRoles([light, red], PAGE);
  assert.equal(decide(light, DEFAULT_SETTINGS).fill, 0);
  assert.equal(decide(red, DEFAULT_SETTINGS).fill, 0);
  const greyscale = { ...DEFAULT_SETTINGS, preset: 'greyscale' };
  assert.ok(Math.abs(decide(light, greyscale).fill - 0.3) < 1e-6);
});

test('emphasis goes to coloured headings and highlighted words, not coloured body text', () => {
  const body = [0, 1, 2, 3, 4].map((index) => text(40, 600 - index * 14, 300, 11));
  const colouredBody = text(40, 520, 200, 11, [0.1, 0.5, 0.4]); // like IPA or a translation
  const colouredHeading = text(40, 700, 200, 18, [0.85, 0.3, 0.1]);
  const highlight = rect([1, 0.9, 0.2], 38, 476, 64, 15);
  const highlighted = text(40, 480, 60, 11);
  assignRoles([...body, colouredBody, colouredHeading, highlight, highlighted], PAGE);
  const settings = { ...DEFAULT_SETTINGS, emphasis: 'bold' };
  assert.equal(decide(colouredBody, settings).renderMode, undefined, 'no emphasis for coloured body text');
  assert.equal(decide(colouredHeading, settings).renderMode, 2, 'coloured heading is bold');
  assert.equal(decide(highlighted, settings).renderMode, 2, 'highlighted word is bold');
  assert.equal(decide(colouredHeading, { ...settings, emphasis: 'off' }).renderMode, undefined);
});
