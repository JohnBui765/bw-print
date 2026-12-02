// js/check/audit.js
//
// The audit reads a finished PDF and checks the promises the black-and-white
// version makes (CLAUDE.md, "Checks"):
//   colour      every colour used for painting, every image and every gradient is grey
//   thin-line   no stroke, and no line drawn as a filled shape, is thinner than 0.5 pt
//               (text outlines are exempt: faux bold uses a thinner stroke on purpose)
//   light-text  no visible text is lighter than 60% black
//   dark-area   no fill darker than 50% grey covers more than 4% of a page
// The engine runs it on every output; the tests use it too.

import { PDFDocument } from '../../vendor/pdf-lib/pdf-lib.esm.min.js';
import { AUDIT, COLOUR } from '../engine/config.js';
import { darkness, isGrey, makeColourSpace, shadingRgb } from '../engine/colour.js';
import { IDENTITY, boxArea, scaleOf } from '../engine/geometry.js';
import { createCaches, currentRgb, Interpreter, shapeOf } from '../engine/interpreter.js';
import { pageBox, pageContentBytes, pageResources, PDFName, PDFStream, refKey, resolve, streamData, toPlain } from '../engine/pdfdoc.js';
import { isName, tokenize } from '../engine/tokenizer.js';

const MAX_ISSUES_PER_PAGE = 20;
const MAX_DEPTH = 12;

export async function auditDocument(bytes) {
  let document;
  try {
    document = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (error) {
    return { ok: false, issues: [{ page: null, kind: 'unreadable', message: `The output could not be read (${error?.message ?? error}).` }] };
  }
  const context = document.context;
  const caches = createCaches();
  const issues = [];
  document.getPages().forEach((page, index) => {
    const pageIssues = auditPage(context, page.node, caches);
    for (const issue of pageIssues.slice(0, MAX_ISSUES_PER_PAGE)) issues.push({ page: index + 1, ...issue });
  });
  return { ok: issues.length === 0, issues };
}

function auditPage(context, pageNode, caches) {
  const box = pageBox(context, pageNode);
  const pageArea = boxArea(box);
  const found = new Map(); // one issue per kind and message
  const report = (kind, message) => {
    const key = `${kind}|${message}`;
    if (!found.has(key)) found.set(key, { kind, message });
  };
  let ops;
  try {
    ops = tokenize(pageContentBytes(context, pageNode));
  } catch (error) {
    report('unreadable', `Page content could not be read (${error?.message ?? error}).`);
    return [...found.values()];
  }
  walk({ context, ops, resources: pageResources(context, pageNode), matrix: IDENTITY, caches, depth: 0, report, pageArea, visited: new Set(), areas: [] });
  return [...found.values()];
}

function walk({ context, ops, resources, matrix, caches, depth, report, pageArea, visited, areas }) {
  const interpreter = new Interpreter({ context, resources, matrix, caches });
  for (let index = 0; index < ops.length; index += 1) {
    const event = interpreter.step(ops[index], index);
    if (!event) continue;
    const check = CHECKS[event.kind];
    if (check) check(event, { context, report, pageArea, interpreter, areas });
    if (event.kind === 'form' && depth < MAX_DEPTH) {
      const key = refKey(event.ref);
      if (key && visited.has(key)) continue;
      if (key) visited.add(key);
      let formOps;
      try {
        formOps = tokenize(streamData(event.stream));
      } catch {
        report('unreadable', 'A form could not be read.');
        continue;
      }
      walk({ context, ops: formOps, resources: event.resources, matrix: event.matrix, caches, depth: depth + 1, report, pageArea, visited, areas });
    }
  }
}

const CHECKS = {
  path(event, { context, report, pageArea, interpreter, areas }) {
    const { state, paint } = event;
    const shape = shapeOf(event);
    if (paint.fill) {
      checkPaint(state, 'fill', report, context, interpreter);
      const rgb = currentRgb(state, 'fill');
      if (rgb && darkness(rgb) > AUDIT.darkAreaDarkness && boxArea(shape.box) > AUDIT.darkAreaShare * pageArea) {
        report('dark-area', `A dark fill covers ${Math.round((100 * boxArea(shape.box)) / pageArea)}% of the page.`);
      }
      const thin = shape.thickness < AUDIT.minLineWidth - AUDIT.lineWidthTolerance && shape.length >= 6 * shape.thickness;
      if (!paint.stroke && thin && shape.length > 1) {
        report('thin-line', `A line drawn as a filled shape is ${shape.thickness.toFixed(2)} pt thick.`);
      }
    }
    if (paint.stroke) {
      checkPaint(state, 'stroke', report, context, interpreter);
      const width = state.lineWidth * scaleOf(state.ctm);
      // A stroke in the fill's own colour thickens the shape: what shows is both together.
      const fillRgb = paint.fill ? currentRgb(state, 'fill') : null;
      const strokeRgb = currentRgb(state, 'stroke');
      const thickening = fillRgb && strokeRgb && fillRgb.every((channel, index) => Math.abs(channel - strokeRgb[index]) < 0.01);
      const visible = thickening ? shape.thickness + width : width;
      if (visible < AUDIT.minLineWidth - AUDIT.lineWidthTolerance) {
        report('thin-line', `A line is ${visible.toFixed(2)} pt wide.`);
      }
    }
    if (paint.fill) remember(areas, shape.box, currentRgb(state, 'fill') ?? patternRgb(state, context), false);
  },

  text(event, { context, report, interpreter, areas }) {
    const { state } = event;
    const mode = state.renderMode;
    if (mode === 3 || mode === 7) return; // invisible text
    if ([0, 2, 4, 6].includes(mode)) {
      checkPaint(state, 'fill', report, context, interpreter);
      const rgb = currentRgb(state, 'fill');
      if (rgb && darkness(rgb) < AUDIT.lightTextDarkness && !readableOnBackdrop(rgb, backdropAt(areas, event.box))) {
        report('light-text', `Text is only ${Math.round(darkness(rgb) * 100)}% black.`);
      }
    }
    if ([1, 2, 5, 6].includes(mode)) checkPaint(state, 'stroke', report, context, interpreter);
  },

  image(event, { context, report, interpreter, areas }) {
    if (!event.isMask) remember(areas, event.box, null, true);
    if (event.isMask) {
      checkPaint(event.state, 'fill', report, context, interpreter);
      return;
    }
    const space = event.stream.dict.get(PDFName.of('ColorSpace'));
    if (!space) return; // a JPEG 2000 image with its own colour space: reported by the engine
    if (!isGreySpace(toPlain(context, space), interpreter, context)) report('colour', 'An image is still in colour.');
  },

  'inline-image'(event, { context, report, interpreter, areas }) {
    if (!event.isMask) remember(areas, event.box, null, true);
    if (event.isMask) {
      checkPaint(event.state, 'fill', report, context, interpreter);
      return;
    }
    const space = event.dict.get('CS') ?? event.dict.get('ColorSpace');
    const expanded = expandInline(space);
    if (expanded && !isGreySpace(expanded, interpreter, context)) report('colour', 'An inline image is still in colour.');
  },

  shading(event, { context, report, interpreter, areas }) {
    if (!shadingIsGrey(event.shading, context, interpreter)) report('colour', 'A gradient is still in colour.');
    remember(areas, event.box, shadingRgb(context, event.shading), false);
  },
};

// Painted areas so far on the page, to know what each piece of text sits on.
function remember(areas, box, rgb, isImage) {
  areas.push({ box, rgb, isImage });
}

function backdropAt(areas, textBox) {
  const x = (textBox[0] + textBox[2]) / 2;
  const y = (textBox[1] + textBox[3]) / 2;
  for (let index = areas.length - 1; index >= 0; index -= 1) {
    const { box } = areas[index];
    if (x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]) return areas[index];
  }
  return null;
}

// Light text is fine on a photo, or on a fill clearly darker than itself.
function readableOnBackdrop(textRgb, backdrop) {
  if (!backdrop) return false;
  if (backdrop.isImage) return true;
  return backdrop.rgb !== null && darkness(backdrop.rgb) - darkness(textRgb) >= COLOUR.readableContrast;
}

function patternRgb(state, context) {
  const pattern = state.fillPattern;
  if (pattern?.type !== 'shading') return null;
  return shadingRgb(context, resolve(context, pattern.object.get(PDFName.of('Shading'))));
}

function checkPaint(state, target, report, context, interpreter) {
  const pattern = state[`${target}Pattern`];
  if (pattern) {
    if (pattern.type === 'shading') {
      const shading = resolve(context, pattern.object.get(PDFName.of('Shading')));
      if (shading && !shadingIsGrey(shading, context, interpreter)) report('colour', 'A gradient is still in colour.');
    }
    return; // tiling patterns are not checked inside
  }
  const rgb = currentRgb(state, target);
  if (rgb && !isGrey(rgb)) report('colour', `A ${target === 'fill' ? 'fill or text' : 'line'} colour is not grey.`);
}

function shadingIsGrey(shading, context, interpreter) {
  const dictionary = shading instanceof PDFStream ? shading.dict : shading;
  const space = dictionary?.get?.(PDFName.of('ColorSpace'));
  if (!space) return true;
  return isGreySpace(toPlain(context, space), interpreter, context);
}

const ABBREVIATIONS = { G: 'DeviceGray', RGB: 'DeviceRGB', CMYK: 'DeviceCMYK', I: 'Indexed' };

function expandInline(space) {
  if (isName(space) && ABBREVIATIONS[space.value]) return { type: 'name', value: ABBREVIATIONS[space.value] };
  if (Array.isArray(space) && isName(space[0], 'I')) {
    const base = isName(space[1]) && ABBREVIATIONS[space[1].value] ? { type: 'name', value: ABBREVIATIONS[space[1].value] } : space[1];
    return [{ type: 'name', value: 'Indexed' }, base, ...space.slice(2)];
  }
  return space;
}

// A colour space is grey when every colour it can produce is grey. We test
// the corners and the middle of its input range, and every palette entry.
function isGreySpace(plain, interpreter, context) {
  const lookupNamed = (key) => {
    const { object } = interpreter.resource('ColorSpace', key);
    return object === undefined ? undefined : toPlain(context, object);
  };
  let space;
  try {
    space = makeColourSpace(plain, lookupNamed);
  } catch {
    return false;
  }
  if (space.family === 'DeviceGray') return true;
  if (space.family === 'Indexed') {
    for (let index = 0; index <= space.highest; index += 1) if (!isGrey(space.toRgb([index]))) return false;
    return true;
  }
  if (space.family === 'Lab') return false;
  const count = space.components;
  if (count === 0 || count > 8) return false;
  for (let corner = 0; corner < 2 ** count; corner += 1) {
    const values = Array.from({ length: count }, (_, bit) => (corner >> bit) & 1);
    if (!isGrey(space.toRgb(values))) return false;
  }
  return isGrey(space.toRgb(new Array(count).fill(0.5)));
}

