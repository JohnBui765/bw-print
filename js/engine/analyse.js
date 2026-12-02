// js/engine/analyse.js
//
// Pass 1 of a page: walk its content stream, and every Form XObject it draws,
// and write down a "record" for each thing that gets painted: its kind (fill,
// stroke, text, image, gradient), where it is (a box in page space), its
// colour as it would look on white paper, and its shape. The role rules
// (roles.js) then look at all the records of a page together.

import { currentRgb, createCaches, Interpreter, isInvisibleColour, shapeOf } from './interpreter.js';
import { onWhite, shadingRgb } from './colour.js';
import { PDFName, resolve } from './pdfdoc.js';
import { boxArea, scaleOf } from './geometry.js';
import { refKey, streamData } from './pdfdoc.js';
import { tokenize } from './tokenizer.js';

const MAX_FORM_DEPTH = 12;

// Analyses one content stream and everything it draws.
// Returns { records, forms: [{ key, ref, stream, ops, resources, matrix, clipBox }], type3Fonts: Set }.
export function analyseContent({ context, ops, resources, matrix, clipBox, caches = createCaches(), seenForms = new Set() }) {
  const result = { records: [], forms: [], type3Fonts: new Set() };
  walk({ context, ops, resources, matrix, clipBox, caches, streamKey: 'page', depth: 0, result, seenForms });
  return result;
}

function walk({ context, ops, resources, matrix, clipBox, caches, streamKey, depth, result, seenForms }) {
  const interpreter = new Interpreter({ context, resources, matrix, caches, clipBox });
  for (let index = 0; index < ops.length; index += 1) {
    const event = interpreter.step(ops[index], index);
    if (!event) continue;
    const key = `${streamKey}#${index}`;
    if (event.kind === 'form') {
      walkForm(event, { context, caches, depth, result, seenForms });
      continue;
    }
    const record = recordFor(event, key, result.records.length, context);
    if (record) result.records.push(record);
    if (event.kind === 'text' && event.font?.isType3) result.type3Fonts.add(event.font);
  }
}

function walkForm(event, { context, caches, depth, result, seenForms }) {
  const key = event.ref ? `form:${refKey(event.ref)}` : null;
  // A form is analysed (and later rewritten) once, at its first use.
  if (!key || seenForms.has(key) || depth >= MAX_FORM_DEPTH) return;
  seenForms.add(key);
  let ops;
  try {
    ops = tokenize(streamData(event.stream));
  } catch {
    return; // a form we cannot decode is left exactly as it is
  }
  result.forms.push({
    key,
    ref: event.ref,
    stream: event.stream,
    ops,
    resources: event.resources,
    matrix: event.matrix,
    clipBox: event.clipBox,
  });
  walk({
    context,
    ops,
    resources: event.resources,
    matrix: event.matrix,
    clipBox: event.clipBox,
    caches,
    streamKey: key,
    depth: depth + 1,
    result,
    seenForms,
  });
}

// How a colour looks on paper: its sRGB value flattened onto white at its opacity.
function paint(state, target, context) {
  const alpha = target === 'fill' ? state.fillAlpha : state.strokeAlpha;
  const pattern = state[`${target}Pattern`];
  // A gradient is described by the colour in its middle.
  const rgb = pattern?.type === 'shading'
    ? shadingRgb(context, resolve(context, pattern.object.get(PDFName.of('Shading'))))
    : currentRgb(state, target);
  return {
    rgb: rgb ? onWhite(rgb, alpha) : null,
    originalRgb: rgb,
    alpha,
    pattern: pattern ? { type: pattern.type, uncoloured: pattern.uncoloured, name: pattern.name } : null,
    invisible: isInvisibleColour(state, target) || alpha <= 0.02,
  };
}

function recordFor(event, key, order, context) {
  const state = event.state;
  const base = { key, order, kind: event.kind, scale: scaleOf(state.ctm), softMask: state.softMask };

  if (event.kind === 'path') {
    if (!event.paint.fill && !event.paint.stroke) return null; // clipping only
    const shape = shapeOf(event);
    const kind = event.paint.fill && event.paint.stroke ? 'fillStroke' : event.paint.fill ? 'fill' : 'stroke';
    return {
      ...base,
      kind,
      box: shape.box,
      area: boxArea(shape.box),
      shape,
      evenOdd: event.paint.evenOdd,
      fill: event.paint.fill ? paint(state, 'fill', context) : null,
      stroke: event.paint.stroke ? { ...paint(state, 'stroke', context), widthPt: state.lineWidth * scaleOf(state.ctm) } : null,
    };
  }

  if (event.kind === 'text') {
    const mode = state.renderMode;
    return {
      ...base,
      box: event.box,
      area: boxArea(event.box),
      fontHeight: event.fontHeight,
      baselineY: event.baselineStart[1],
      renderMode: mode,
      isType3: event.font?.isType3 === true,
      invisibleText: mode === 3 || mode === 7,
      fill: [0, 2, 4, 6].includes(mode) ? paint(state, 'fill', context) : null,
      stroke: [1, 2, 5, 6].includes(mode) ? { ...paint(state, 'stroke', context), widthPt: state.lineWidth * scaleOf(state.ctm) } : null,
    };
  }

  if (event.kind === 'image' || event.kind === 'inline-image') {
    return {
      ...base,
      kind: 'image',
      inline: event.kind === 'inline-image',
      box: event.box,
      area: boxArea(event.box),
      isMask: event.isMask,
      ref: event.ref,
      alpha: state.fillAlpha,
      fill: event.isMask ? paint(state, 'fill', context) : null,
    };
  }

  if (event.kind === 'shading') {
    return {
      ...base,
      box: event.box,
      area: boxArea(event.box),
      hasClipPath: Boolean(event.clipPath),
      fill: shadingPaint(context, event.shading, state.fillAlpha),
    };
  }
  return null;
}

function shadingPaint(context, shading, alpha) {
  const rgb = shadingRgb(context, shading);
  return { rgb: rgb ? onWhite(rgb, alpha) : null, originalRgb: rgb, alpha, pattern: { type: 'shading' }, invisible: alpha <= 0.02 };
}
