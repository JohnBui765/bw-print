// js/engine/rules.js
//
// The black-and-white rules (CLAUDE.md, "Rules"). Given a record and its
// role, decide() says what the rewritten operation should paint:
//
//   { fill: grey | null,          grey level 0 (black) to 1 (white) for the fill
//     stroke: grey | null,        grey level for the stroke
//     strokeWidth: number | null, stroke width in the stream's own units (null = keep)
//     solidDash: boolean,         force a solid line (for borders we add)
//     paint: 'f' | 'B' | ...,     the painting operator to write (paths only)
//     invisible: boolean,         paint nothing (keep any clipping)
//     imageAlpha: number,         opacity to keep for an image
//     remove / replaceShading,    for the "sh" operator
//     keepOriginalColour }        for kept tiling patterns (greyscale preset)

import { darkness, isGrey, isWhite, luminance } from './colour.js';
import { COLOUR, STYLE } from './config.js';

const round = (value) => Math.round(value * 10000) / 10000;
const BLACK = 0;
const WHITE = 1;

// Painting operators with a stroke added (fill becomes fill + stroke).
const WITH_STROKE = { f: 'B', F: 'B', 'f*': 'B*', B: 'B', 'B*': 'B*', b: 'b', 'b*': 'b*' };
// Painting operators with the stroke taken away.
const WITHOUT_STROKE = { B: 'f', 'B*': 'f*', b: 'f', 'b*': 'f*', f: 'f', F: 'f', 'f*': 'f*' };

export function decide(record, settings) {
  const preset = settings.preset === 'greyscale' ? greyscaleRules : photocopyRules;
  return preset(record, settings);
}

// A width in points converted to the stream's own units.
function userWidth(record, points) {
  return round(points / (record.scale || 1));
}

function strokeWidthAtLeast(record, minimum) {
  const width = record.stroke?.widthPt ?? 0;
  return width >= minimum ? null : userWidth(record, minimum);
}

// ---------------------------------------------------------------- Photocopy-safe

function photocopyRules(record, settings) {
  const minimum = settings.minLineWidth;
  const op = record.op;
  switch (record.role) {
    case 'invisible':
      return { invisible: true };
    case 'text':
      return textDecision(record, settings);
    case 'image':
      if (record.isMask) return { fill: BLACK };
      return { imageAlpha: record.alpha };
    case 'background':
      if (record.kind === 'shading') return { remove: true };
      if (record.kind === 'image') return { fill: WHITE };
      if (record.kind === 'stroke') return { stroke: WHITE, strokeWidth: null };
      return withOptionalStroke(record, WHITE, minimum, op);
    case 'line':
      return lineDecision(record, minimum, op);
    case 'box':
      if (record.kind === 'shading') return { replaceShading: true, fill: WHITE, stroke: BLACK, strokeWidth: userWidth(record, STYLE.boxBorderWidth), solidDash: true };
      return bordered(record, WHITE, Math.max(STYLE.boxBorderWidth, minimum), op);
    case 'highlight':
    case 'stripe':
      return withOptionalStroke(record, WHITE, minimum, op);
    case 'mark':
      if (record.kind === 'image') return { fill: BLACK };
      if (record.textsOnTop?.length > 0) return bordered(record, WHITE, Math.max(STYLE.markOutlineWidth, minimum), op);
      return withOptionalStroke(record, BLACK, minimum, op);
    case 'chart':
      return bordered(record, chartGrey(record.fill?.rgb), Math.max(STYLE.chartOutlineWidth, minimum), op);
    default:
      return withOptionalStroke(record, BLACK, minimum, op);
  }
}

// Fill with `grey`; keep an existing stroke but make it black and thick enough.
function withOptionalStroke(record, grey, minimum, op) {
  if (!record.stroke) return { fill: grey, paint: WITHOUT_STROKE[op] ?? op };
  return { fill: grey, stroke: BLACK, strokeWidth: strokeWidthAtLeast(record, minimum), paint: op };
}

// Fill with `grey` and draw a solid black border of at least `width` points.
function bordered(record, grey, width, op) {
  const existing = record.stroke?.widthPt ?? 0;
  return {
    fill: grey,
    stroke: BLACK,
    strokeWidth: existing >= width ? null : userWidth(record, width),
    solidDash: !record.stroke,
    paint: WITH_STROKE[op] ?? 'B',
  };
}

// Lines: black and at least the minimum width. A filled shape thinner than
// the minimum is thickened with a stroke of the missing width.
function lineDecision(record, minimum, op) {
  if (record.kind === 'stroke') {
    return { stroke: BLACK, strokeWidth: strokeWidthAtLeast(record, minimum), paint: op };
  }
  const thickness = record.shape?.thickness ?? minimum;
  if (thickness >= minimum && !record.stroke) return { fill: BLACK, paint: WITHOUT_STROKE[op] ?? op };
  const extra = Math.max(minimum - thickness, record.stroke?.widthPt ?? 0, 0.01);
  return { fill: BLACK, stroke: BLACK, strokeWidth: userWidth(record, Math.max(extra, record.stroke ? minimum : extra)), solidDash: !record.stroke, paint: WITH_STROKE[op] ?? 'B' };
}

// Until M3 adds patterns, chart fills become light greys that keep the
// original order of lightness: darker colours give darker (but still light) greys.
export function chartGrey(rgb) {
  const level = rgb ? luminance(rgb) : 0.5;
  return round(STYLE.chartGreyDarkest + level * (STYLE.chartGreyLightest - STYLE.chartGreyDarkest));
}

// ---------------------------------------------------------------- text

function textDecision(record, settings) {
  const decision = {};
  if (record.fill) decision.fill = textGrey(record, record.fill, settings);
  if (record.stroke) {
    decision.stroke = textGrey(record, record.stroke, settings);
    decision.strokeWidth = null; // text outlines are not lines: their width is kept
  }
  const emphasis = emphasisFor(record, settings);
  if (emphasis === 'bold') {
    // Faux bold: fill and stroke the glyphs (rendering mode 2) with a thin black outline.
    Object.assign(decision, { renderMode: 2, stroke: BLACK, strokeWidth: userWidth(record, STYLE.fauxBoldWidth), solidDash: true });
  } else if (emphasis === 'underline') {
    decision.underline = { width: userWidth(record, STYLE.underlineWidth) };
  }
  return decision;
}

// A coloured heading or a highlighted word loses its colour, so it gets
// emphasis instead (Photocopy-safe preset only). Coloured body text does not:
// colour-coding that runs through a page (IPA, translations) would turn into
// underlines everywhere. Type 3 fonts ignore the rendering mode (PDF spec),
// so they are underlined instead of made bold.
function emphasisFor(record, settings) {
  if (settings.preset === 'greyscale' || settings.emphasis === 'off' || !record.fill?.originalRgb) return null;
  const colouredHeading = record.isHeading && !isGrey(record.fill.originalRgb);
  const highlighted = record.backdrop?.role === 'highlight';
  if (!colouredHeading && !highlighted) return null;
  if (settings.emphasis === 'underline' || record.isType3 || record.renderMode !== 0) return 'underline';
  return 'bold';
}

function textGrey(record, paint, settings) {
  if (!paint.rgb) return BLACK; // gradient or pattern text
  const backdrop = record.backdrop;
  if (settings.preset === 'greyscale') {
    // On a dark background, light text stays light (it was meant to stand out).
    if (backdrop && backdropDarkness(backdrop) - darkness(paint.rgb) >= COLOUR.readableContrast) return round(luminance(paint.rgb));
    if (darkness(paint.rgb) < COLOUR.lightTextDarkness) return round(1 - settings.textDarkness);
    return round(luminance(paint.rgb));
  }
  // Photocopy-safe: all text is black, except white text on a photo, which
  // stays white because the photo keeps its dark tones.
  if (isWhite(paint.rgb) && backdrop?.kind === 'image' && !backdrop.isMask) return WHITE;
  return BLACK;
}

function backdropDarkness(record) {
  if (record.kind === 'image') return record.isMask ? 1 : 0.6;
  return record.fill?.rgb ? darkness(record.fill.rgb) : 0;
}

// ---------------------------------------------------------------- Greyscale only

function greyscaleRules(record, settings) {
  const minimum = settings.minLineWidth;
  const op = record.op;
  if (record.role === 'invisible') return { invisible: true };
  if (record.role === 'text') return textDecision(record, settings);
  if (record.kind === 'image') {
    if (record.isMask) return { fill: greyOf(record.fill) };
    return { imageAlpha: record.alpha };
  }
  if (record.kind === 'shading') return { keepShading: true };

  const decision = { paint: op };
  if (record.fill) {
    // Kept gradients are turned grey through their colour space (images.js);
    // tiling patterns become a flat light grey.
    if (record.fill.pattern?.type === 'shading') decision.keepFillPattern = true;
    else decision.fill = record.fill.pattern ? 0.85 : greyOf(record.fill);
  }
  if (record.stroke) {
    decision.stroke = greyOf(record.stroke);
    decision.strokeWidth = strokeWidthAtLeast(record, minimum);
  }
  if (record.role === 'line' && record.kind !== 'stroke' && (record.shape?.thickness ?? minimum) < minimum) {
    decision.stroke = decision.fill ?? BLACK;
    decision.strokeWidth = userWidth(record, minimum - record.shape.thickness);
    decision.solidDash = !record.stroke;
    decision.paint = WITH_STROKE[op] ?? 'B';
  }
  return decision;
}

function greyOf(paint) {
  if (!paint?.rgb) return 0.5;
  return round(luminance(paint.rgb));
}

