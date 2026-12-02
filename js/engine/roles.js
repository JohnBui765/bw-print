// js/engine/roles.js
//
// Decides what each painted thing on a page *is*, because the rules treat a
// heading band, a table rule and a pie slice differently. The roles are:
//   text        any text
//   box         bands, tinted boxes, gradients, big shapes (white + border)
//   line        rules, borders, underlines, strokes (black, at least 0.5 pt)
//   mark        small icons, bullets, badges (black)
//   chart       pie slices, bars, legend swatches (light styles)
//   highlight   a coloured background hugging one line of text (white, no border)
//   stripe      alternating table rows (white, no border)
//   background  white fills (left alone)
//   image       pictures
//   invisible   fully transparent paint (dropped)
//
// The order of the tests matters; the first match wins (CLAUDE.md, "Roles").

import { isWhite, toHex } from './colour.js';
import { boxArea, boxCentre, boxContainsPoint, boxHeight, boxWidth, unionBox } from './geometry.js';
import { ROLES } from './config.js';

export function assignRoles(records, pageBox) {
  const page = {
    width: boxWidth(pageBox),
    height: boxHeight(pageBox),
    area: boxArea(pageBox),
  };
  const texts = records.filter((record) => record.kind === 'text' && !record.invisibleText);
  const fills = records.filter((record) => record.fill && (record.kind === 'fill' || record.kind === 'fillStroke'));

  for (const fill of fills) fill.textsOnTop = textsOnTop(fill, texts);
  const chartColours = findChartColours(fills, texts);
  const stripes = findStripes(fills);

  for (const record of records) {
    record.role = roleOf(record, { page, chartColours, stripes });
  }
  for (const text of texts) text.backdrop = backdropOf(text, records);
  markHeadings(texts);
  return records;
}

// Headings are text clearly larger than the page's body text (the most common
// size, measured as the median height of the page's text runs).
function markHeadings(texts) {
  if (texts.length === 0) return;
  const heights = texts.map((text) => text.fontHeight).sort((a, b) => a - b);
  const body = heights[Math.floor(heights.length / 2)];
  for (const text of texts) text.isHeading = text.fontHeight >= ROLES.headingSizeRatio * body;
}

// ---------------------------------------------------------------- the decision

function roleOf(record, { page, chartColours, stripes }) {
  switch (record.kind) {
    case 'text':
      return 'text';
    case 'image':
      if (!record.isMask) return 'image';
      if (record.fill?.invisible) return 'invisible';
      return record.fill?.rgb && isWhite(record.fill.rgb) ? 'background' : 'mark';
    case 'shading':
      if (record.fill.invisible) return 'invisible';
      return record.area >= 0.8 * page.area ? 'background' : 'box';
    case 'stroke':
      if (record.stroke.invisible) return 'invisible';
      return record.stroke.rgb && isWhite(record.stroke.rgb) ? 'background' : 'line';
    default:
      return fillRole(record, { page, chartColours, stripes });
  }
}

function fillRole(record, { page, chartColours, stripes }) {
  const { fill, shape } = record;
  if (fill.invisible) return record.stroke && !record.stroke.invisible ? 'line' : 'invisible';

  // 1. Gradients and patterned areas are boxes (a full-page one is the background).
  if (fill.pattern) return record.area >= 0.8 * page.area ? 'background' : 'box';
  // White paint stays white: page backgrounds, knock-outs.
  if (isWhite(fill.rgb)) return 'background';

  // 2. Thin and long: a rule, border or underline drawn as a filled shape.
  if (isLineLike(shape)) return 'line';

  // 3. Chart series: a colour also used by a legend swatch, or a pie wedge.
  if (chartColours.has(toHex(fill.rgb))) return 'chart';
  if (shape.isWedge && record.area >= ROLES.markMaxArea) return 'chart';

  // 4. A coloured background that hugs one line of text, and table stripes.
  if (isHighlight(record)) return 'highlight';
  if (stripes.has(record)) return 'stripe';

  // 5. Big fills with text on them, and big rectangles, are boxes.
  const hasText = record.textsOnTop.length > 0;
  if (hasText && record.area > ROLES.boxTextAreaShare * page.area) return 'box';
  const wide = boxWidth(record.box) > ROLES.boxWideShare * page.width || boxHeight(record.box) > ROLES.boxWideShare * page.height;
  if (((shape.isRectangle || shape.isRoundedRectangle) && wide) || record.area > ROLES.boxAreaShare * page.area) return 'box';

  // 6. Small things are marks; anything else with text on it is a box.
  if (record.area < ROLES.markMaxArea) return 'mark';
  if (hasText) return 'box';
  return 'chart';
}

function isLineLike(shape) {
  const aspect = shape.length / Math.max(shape.thickness, 0.01);
  if (shape.thickness < ROLES.lineMaxThickness && aspect >= ROLES.lineMinAspect) return true;
  // Thick accent bars count too, but only straight-sided ones.
  return shape.isRectangle && shape.thickness <= ROLES.barMaxThickness && aspect >= ROLES.barMinAspect;
}

// ---------------------------------------------------------------- helpers

// Text painted after `fill` whose centre lies inside it.
function textsOnTop(fill, texts) {
  return texts.filter((text) => {
    if (text.order < fill.order) return false;
    const [x, y] = boxCentre(text.box);
    return boxContainsPoint(fill.box, x, y, 0.5);
  });
}

// A highlight is no taller than about two lines of its text, holds a single
// line, and is not much wider than that text.
function isHighlight(record) {
  const texts = record.textsOnTop;
  if (texts.length === 0) return false;
  if (!record.shape.isRectangle && !record.shape.isRoundedRectangle) return false;
  if (boxWidth(record.box) < ROLES.highlightMinAspect * boxHeight(record.box)) return false;
  const heights = texts.map((text) => text.fontHeight).sort((a, b) => a - b);
  const lineHeight = heights[Math.floor(heights.length / 2)];
  if (boxHeight(record.box) > ROLES.highlightMaxLineHeights * lineHeight) return false;
  const baselines = texts.map((text) => text.baselineY);
  if (Math.max(...baselines) - Math.min(...baselines) > 0.5 * lineHeight) return false;
  const textBox = texts.reduce((box, text) => unionBox(box, text.box), null);
  const padding = ROLES.highlightMaxPadding;
  return record.box[0] >= textBox[0] - padding && record.box[2] <= textBox[2] + padding;
}

// Legends: small, nearly square swatches with a text label just to their
// right. Their colours count as chart series when a bigger fill elsewhere on
// the page shares them and at least two such colours exist.
function findChartColours(fills, texts) {
  const swatches = fills.filter((fill) => isSwatch(fill) && hasLabelBeside(fill, texts));
  const colours = new Set();
  for (const swatch of swatches) {
    const hex = toHex(swatch.fill.rgb);
    const shared = fills.some((other) => other !== swatch && !other.fill.pattern && other.fill.rgb
      && toHex(other.fill.rgb) === hex && other.area > 2 * swatch.area && !isLineLike(other.shape));
    if (shared) colours.add(hex);
  }
  return colours.size >= 2 ? colours : new Set();
}

function isSwatch(fill) {
  if (fill.fill.pattern || !fill.fill.rgb || isWhite(fill.fill.rgb) || fill.textsOnTop.length > 0) return false;
  const width = boxWidth(fill.box);
  const height = boxHeight(fill.box);
  const small = Math.min(width, height) >= ROLES.swatchMinSide && Math.max(width, height) <= ROLES.swatchMaxSide;
  return small && Math.max(width, height) / Math.max(Math.min(width, height), 0.01) <= ROLES.swatchMaxAspect;
}

function hasLabelBeside(swatch, texts) {
  const size = Math.max(boxWidth(swatch.box), boxHeight(swatch.box));
  return texts.some((text) => {
    const gap = text.box[0] - swatch.box[2];
    const overlapsVertically = text.box[1] < swatch.box[3] + size / 2 && text.box[3] > swatch.box[1] - size / 2;
    return gap >= -1 && gap <= 3 * size + 6 && overlapsVertically;
  });
}

// Table stripes. Browsers often paint each cell of a striped row separately,
// so cells of one colour that touch side by side are first joined into rows.
// Rows of one colour with the same left and right edges, stacked with no gap
// or with gaps about one row high, are stripes when there are at least three
// of them, or at least two that are each made of several cells (a real table).
function findStripes(fills) {
  const tolerance = ROLES.stripeAlignTolerance;
  const snap = (value) => Math.round(value / tolerance);
  const cells = fills.filter((fill) => !fill.fill.pattern && fill.fill.rgb && !isWhite(fill.fill.rgb)
    && fill.shape.isRectangle && boxHeight(fill.box) <= ROLES.stripeMaxHeight);

  // 1. Join touching cells with the same colour, top and bottom into rows.
  const lines = groupBy(cells, (cell) => `${toHex(cell.fill.rgb)}|${snap(cell.box[1])}|${snap(cell.box[3])}`);
  const rows = [];
  for (const line of lines.values()) {
    const sorted = [...line].sort((a, b) => a.box[0] - b.box[0]);
    let row = null;
    for (const cell of sorted) {
      if (row && cell.box[0] - row.box[2] <= tolerance) {
        row.cells.push(cell);
        row.box = unionBox(row.box, cell.box);
      } else {
        row = { colour: toHex(cell.fill.rgb), box: [...cell.box], cells: [cell] };
        rows.push(row);
      }
    }
  }

  // 2. Stack rows with the same colour and edges, and check their spacing.
  const stripes = new Set();
  const stacks = groupBy(rows, (row) => `${row.colour}|${snap(row.box[0])}|${snap(row.box[2])}`);
  for (const stack of stacks.values()) {
    const multiCell = stack.every((row) => row.cells.length >= 2);
    if (stack.length < ROLES.stripeMinRows && !(stack.length >= 2 && multiCell)) continue;
    const sorted = [...stack].sort((a, b) => b.box[3] - a.box[3]); // top to bottom
    const regular = sorted.slice(1).every((row, index) => {
      const above = sorted[index];
      const gap = above.box[1] - row.box[3];
      const rowHeight = (boxHeight(above.box) + boxHeight(row.box)) / 2;
      return gap >= -0.5 && (gap <= 0.5 || Math.abs(gap - rowHeight) <= 0.35 * rowHeight);
    });
    if (regular) for (const row of sorted) for (const cell of row.cells) stripes.add(cell);
  }
  return stripes;
}

function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

// What a piece of text sits on: the topmost fill, gradient or image painted
// before it under its centre, or null for plain paper.
function backdropOf(text, records) {
  const [x, y] = boxCentre(text.box);
  let backdrop = null;
  for (const record of records) {
    if (record.order >= text.order) break;
    if (record.kind === 'text' || record.role === 'invisible' || record.kind === 'stroke') continue;
    if (!boxContainsPoint(record.box, x, y)) continue;
    backdrop = record;
  }
  return backdrop;
}

