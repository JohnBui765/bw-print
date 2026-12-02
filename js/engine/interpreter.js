// js/engine/interpreter.js
//
// Walks a content stream one operation at a time and keeps track of the
// "graphics state": where we are on the page (the current transformation
// matrix, CTM), the fill and stroke colours, line width, opacity, font and
// text position, and the clipping area. Whenever an operation paints
// something, step() returns an event that describes it in page space:
//
//   { kind: 'path', paint: { fill, stroke, evenOdd, close }, clip, path, matrix, state }
//   { kind: 'text', box, fontHeight, font, state }
//   { kind: 'image', stream, ref, box, isMask, state }       an image XObject
//   { kind: 'inline-image', box, isMask, dict, state }
//   { kind: 'form', stream, ref, matrix, resources, state }  a Form XObject to walk into
//   { kind: 'shading', shading, box, clipPath, state }       the "sh" operator
//
// The same interpreter serves three passes: analysis (what is on the page),
// rewriting (emit black-and-white operations) and the audit (check the output).

import { makeColourSpace, DeviceCMYK, DeviceGray, DeviceRGB } from './colour.js';
import { loadFont } from './fonts.js';
import { IDENTITY, emptyBox, intersectBox, multiply, transformBox } from './geometry.js';
import { PATH_OPERATORS, addToPath, analysePath, newPath, transformCommands } from './paths.js';
import { PDFDict, PDFName, PDFRef, PDFStream, get, getDict, getName, getNumber, getNumbers, resolve, toPlain } from './pdfdoc.js';
import { isName } from './tokenizer.js';

export const COLOUR_OPERATORS = new Set(['cs', 'CS', 'sc', 'scn', 'SC', 'SCN', 'g', 'G', 'rg', 'RG', 'k', 'K']);
export const PAINT_OPERATORS = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'n']);
export const TEXT_SHOW_OPERATORS = new Set(['Tj', 'TJ', "'", '"']);
export { PATH_OPERATORS };

const PAINTING = {
  S: { fill: false, stroke: true, evenOdd: false, close: false },
  s: { fill: false, stroke: true, evenOdd: false, close: true },
  f: { fill: true, stroke: false, evenOdd: false, close: true },
  F: { fill: true, stroke: false, evenOdd: false, close: true },
  'f*': { fill: true, stroke: false, evenOdd: true, close: true },
  B: { fill: true, stroke: true, evenOdd: false, close: false },
  'B*': { fill: true, stroke: true, evenOdd: true, close: false },
  b: { fill: true, stroke: true, evenOdd: false, close: true },
  'b*': { fill: true, stroke: true, evenOdd: true, close: true },
  n: { fill: false, stroke: false, evenOdd: false, close: false },
};

const MAX_STACK = 64;

// Caches shared by every interpreter working on one document.
export function createCaches() {
  return { fonts: new Map(), colourSpaces: new WeakMap(), extGStates: new WeakMap(), patterns: new WeakMap() };
}

function initialState(matrix) {
  return {
    ctm: matrix,
    fillSpace: DeviceGray,
    fillValues: [0],
    fillPattern: null,
    strokeSpace: DeviceGray,
    strokeValues: [0],
    strokePattern: null,
    lineWidth: 1,
    dash: [[], 0],
    fillAlpha: 1,
    strokeAlpha: 1,
    softMask: false,
    blendMode: 'Normal',
    font: null,
    fontSize: 0,
    charSpacing: 0,
    wordSpacing: 0,
    hScale: 1,
    leading: 0,
    renderMode: 0,
    rise: 0,
    clipBox: null,
    clipPath: null,
    clipEvenOdd: false,
  };
}

function copyState(state) {
  return { ...state };
}

export class Interpreter {
  // context: the pdf-lib PDFContext; resources: the PDFDict the stream uses;
  // matrix: the CTM when the stream starts (page space for a page).
  constructor({ context, resources, matrix = IDENTITY, caches = createCaches(), clipBox = null }) {
    this.context = context;
    this.resources = resources instanceof PDFDict ? resources : context.obj({});
    this.caches = caches;
    this.state = initialState([...matrix]);
    this.state.clipBox = clipBox ? [...clipBox] : null;
    this.stack = [];
    this.path = newPath();
    this.pendingClip = null;
    this.textMatrix = [...IDENTITY];
    this.lineMatrix = [...IDENTITY];
  }

  // ------------------------------------------------------------ resources

  resource(category, key) {
    const group = getDict(this.context, this.resources, category);
    if (!group) return { object: undefined, ref: undefined };
    const raw = group.get(PDFName.of(key));
    return { object: resolve(this.context, raw), ref: raw instanceof PDFRef ? raw : undefined };
  }

  colourSpace(operand) {
    if (!isName(operand)) return makeColourSpace(operand);
    const key = operand.value;
    const known = { DeviceGray, DeviceRGB, DeviceCMYK, G: DeviceGray, RGB: DeviceRGB, CMYK: DeviceCMYK };
    if (known[key]) return known[key];
    if (key === 'Pattern') return makeColourSpace(operand);
    let perResources = this.caches.colourSpaces.get(this.resources);
    if (!perResources) {
      perResources = new Map();
      this.caches.colourSpaces.set(this.resources, perResources);
    }
    if (!perResources.has(key)) {
      const lookupNamed = (other) => {
        const { object } = this.resource('ColorSpace', other);
        return object === undefined ? undefined : toPlain(this.context, object);
      };
      perResources.set(key, makeColourSpace(operand, lookupNamed));
    }
    return perResources.get(key);
  }

  extGState(key) {
    const { object } = this.resource('ExtGState', key);
    if (!(object instanceof PDFDict)) return null;
    if (this.caches.extGStates.has(object)) return this.caches.extGStates.get(object);
    const context = this.context;
    const font = get(context, object, 'Font');
    const parsed = {
      lineWidth: getNumber(context, object, 'LW', undefined),
      dash: readDash(toPlain(context, object.get(PDFName.of('D')))),
      fillAlpha: getNumber(context, object, 'ca', undefined),
      strokeAlpha: getNumber(context, object, 'CA', undefined),
      blendMode: getName(context, object, 'BM'),
      softMask: object.has(PDFName.of('SMask')) ? getName(context, object, 'SMask') !== 'None' : undefined,
      font: font?.asArray ? font.asArray().map((item) => resolve(context, item)) : undefined,
    };
    this.caches.extGStates.set(object, parsed);
    return parsed;
  }

  pattern(key) {
    const { object } = this.resource('Pattern', key);
    if (!object) return null;
    const type = getNumber(this.context, object, 'PatternType', 0);
    const paintType = getNumber(this.context, object, 'PaintType', 1);
    return { name: key, object, type: type === 2 ? 'shading' : 'tiling', uncoloured: type === 1 && paintType === 2 };
  }

  // ------------------------------------------------------------ stepping

  // Applies one operation. Returns an event when it paints something, else null.
  step(operation, index) {
    const { op, operands } = operation;
    const state = this.state;

    if (PATH_OPERATORS.has(op)) {
      addToPath(this.path, op, operands);
      return null;
    }
    if (PAINT_OPERATORS.has(op)) return this.paintPath(op, index);
    if (TEXT_SHOW_OPERATORS.has(op)) return this.showText(op, operands, index);
    if (COLOUR_OPERATORS.has(op)) {
      this.setColour(op, operands);
      return null;
    }

    switch (op) {
      case 'q':
        if (this.stack.length < MAX_STACK) this.stack.push(copyState(state));
        return null;
      case 'Q':
        if (this.stack.length > 0) this.state = this.stack.pop();
        return null;
      case 'cm':
        if (operands.length === 6 && operands.every((value) => typeof value === 'number')) {
          state.ctm = multiply(operands, state.ctm);
        }
        return null;
      case 'w':
        state.lineWidth = numberOr(operands[0], state.lineWidth);
        return null;
      case 'd':
        state.dash = readDash(operands) ?? state.dash;
        return null;
      case 'gs':
        this.applyExtGState(operands[0]);
        return null;
      case 'W':
      case 'W*':
        this.pendingClip = op;
        return null;
      case 'BT':
        this.textMatrix = [...IDENTITY];
        this.lineMatrix = [...IDENTITY];
        return null;
      case 'Tc':
        state.charSpacing = numberOr(operands[0], 0);
        return null;
      case 'Tw':
        state.wordSpacing = numberOr(operands[0], 0);
        return null;
      case 'Tz':
        state.hScale = numberOr(operands[0], 100) / 100;
        return null;
      case 'TL':
        state.leading = numberOr(operands[0], 0);
        return null;
      case 'Tr':
        state.renderMode = numberOr(operands[0], 0);
        return null;
      case 'Ts':
        state.rise = numberOr(operands[0], 0);
        return null;
      case 'Tf':
        this.setFont(operands[0], numberOr(operands[1], 0));
        return null;
      case 'Td':
        this.moveText(numberOr(operands[0], 0), numberOr(operands[1], 0));
        return null;
      case 'TD':
        state.leading = -numberOr(operands[1], 0);
        this.moveText(numberOr(operands[0], 0), numberOr(operands[1], 0));
        return null;
      case 'Tm':
        if (operands.length === 6 && operands.every((value) => typeof value === 'number')) {
          this.textMatrix = [...operands];
          this.lineMatrix = [...operands];
        }
        return null;
      case 'T*':
        this.moveText(0, -state.leading);
        return null;
      case 'Do':
        return this.drawXObject(operands[0], index);
      case 'BI':
        return this.inlineImage(operation, index);
      case 'sh':
        return this.shading(operands[0], index);
      default:
        return null; // ET, marked content, d0/d1, ri, i, J, j, M, BX/EX...
    }
  }

  applyExtGState(operand) {
    if (!isName(operand)) return;
    const values = this.extGState(operand.value);
    if (!values) return;
    const state = this.state;
    if (values.lineWidth !== undefined) state.lineWidth = values.lineWidth;
    if (values.dash) state.dash = values.dash;
    if (values.fillAlpha !== undefined) state.fillAlpha = values.fillAlpha;
    if (values.strokeAlpha !== undefined) state.strokeAlpha = values.strokeAlpha;
    if (values.blendMode !== undefined) state.blendMode = values.blendMode;
    if (values.softMask !== undefined) state.softMask = values.softMask;
    if (values.font && values.font[0] instanceof PDFDict) {
      state.font = loadFont(this.context, values.font[0], this.caches.fonts);
      state.fontSize = values.font[1]?.asNumber?.() ?? state.fontSize;
    }
  }

  setColour(op, operands) {
    const state = this.state;
    // Upper-case colour operators (CS, SC, SCN, G, RG, K) set the stroke colour.
    const target = op === op.toUpperCase() ? 'stroke' : 'fill';
    switch (op) {
      case 'g': case 'G':
        this.setSpace(target, DeviceGray, operands);
        break;
      case 'rg': case 'RG':
        this.setSpace(target, DeviceRGB, operands);
        break;
      case 'k': case 'K':
        this.setSpace(target, DeviceCMYK, operands);
        break;
      case 'cs': case 'CS': {
        const space = this.colourSpace(operands[0]);
        this.setSpace(target, space, space.initial);
        break;
      }
      default: { // sc, scn, SC, SCN
        const numbers = operands.filter((value) => typeof value === 'number');
        const patternName = operands.find((value) => isName(value));
        state[`${target}Values`] = numbers;
        state[`${target}Pattern`] = patternName ? this.pattern(patternName.value) : null;
      }
    }
  }

  setSpace(target, space, values) {
    this.state[`${target}Space`] = space;
    this.state[`${target}Values`] = values.filter((value) => typeof value === 'number');
    this.state[`${target}Pattern`] = null;
  }

  setFont(operand, size) {
    this.state.fontSize = size;
    if (!isName(operand)) return;
    const { object } = this.resource('Font', operand.value);
    this.state.font = object instanceof PDFDict ? loadFont(this.context, object, this.caches.fonts) : null;
  }

  moveText(x, y) {
    this.lineMatrix = multiply([1, 0, 0, 1, x, y], this.lineMatrix);
    this.textMatrix = [...this.lineMatrix];
  }

  // ------------------------------------------------------------ painting events

  paintPath(op, index) {
    const paint = PAINTING[op];
    const path = this.path;
    const state = this.state;
    const event = {
      kind: 'path',
      op,
      index,
      paint,
      clip: this.pendingClip,
      path,
      matrix: state.ctm,
      state,
    };
    if (this.pendingClip && path.commands.length > 0) {
      const shape = analysePath(path, state.ctm, true);
      state.clipBox = intersectBox(state.clipBox, shape.box);
      state.clipPath = transformCommands(path.commands, state.ctm);
      state.clipEvenOdd = this.pendingClip === 'W*';
    }
    this.pendingClip = null;
    this.path = newPath();
    return path.commands.length > 0 ? event : null;
  }

  showText(op, operands, index) {
    const state = this.state;
    if (op === "'") {
      this.moveText(0, -state.leading);
    } else if (op === '"') {
      state.wordSpacing = numberOr(operands[0], state.wordSpacing);
      state.charSpacing = numberOr(operands[1], state.charSpacing);
      this.moveText(0, -state.leading);
    }
    const font = state.font;
    const textMatrixUser = [...this.textMatrix];
    const start = multiply(this.textMatrix, state.ctm);
    const pieces = op === 'TJ' && Array.isArray(operands[0]) ? operands[0] : [operands[operands.length - 1]];

    let advance = 0;
    let glyphs = 0;
    for (const piece of pieces) {
      if (typeof piece === 'number') {
        advance -= (piece / 1000) * state.fontSize * state.hScale;
        continue;
      }
      if (piece?.type !== 'string' || !font) continue;
      for (const { code, isSpace } of font.readCodes(piece.bytes)) {
        const width = font.widthOf(code);
        advance += (width * state.fontSize + state.charSpacing + (isSpace ? state.wordSpacing : 0)) * state.hScale;
        glyphs += 1;
      }
    }
    this.textMatrix = multiply([1, 0, 0, 1, advance, 0], this.textMatrix);

    const ascent = (font?.ascent ?? 0.8) * state.fontSize + state.rise;
    const descent = (font?.descent ?? -0.2) * state.fontSize + state.rise;
    const box = transformBox(start, [Math.min(0, advance), Math.min(ascent, descent), Math.max(0, advance), Math.max(ascent, descent)]);
    const em = transformBox(start, [0, 0, 0, state.fontSize]);
    return {
      kind: 'text',
      op,
      index,
      box,
      glyphs,
      fontHeight: Math.hypot(em[2] - em[0], em[3] - em[1]) || Math.abs(state.fontSize),
      baselineStart: [start[4], start[5]],
      textMatrix: start,
      textMatrixUser,
      fontSize: state.fontSize,
      rise: state.rise,
      advance,
      font,
      state,
    };
  }

  drawXObject(operand, index) {
    if (!isName(operand)) return null;
    const { object, ref } = this.resource('XObject', operand.value);
    if (!(object instanceof PDFStream)) return null;
    const subtype = getName(this.context, object, 'Subtype');
    const state = this.state;
    if (subtype === 'Image') {
      return {
        kind: 'image',
        op: 'Do',
        index,
        name: operand.value,
        stream: object,
        ref,
        box: transformBox(state.ctm, [0, 0, 1, 1]),
        isMask: get(this.context, object, 'ImageMask')?.asBoolean?.() === true,
        state,
      };
    }
    if (subtype === 'Form') {
      const formMatrix = getNumbers(this.context, object, 'Matrix', [...IDENTITY]);
      const matrix = multiply(formMatrix, state.ctm);
      const bbox = getNumbers(this.context, object, 'BBox', null);
      const resources = getDict(this.context, object, 'Resources') ?? this.resources;
      return {
        kind: 'form',
        op: 'Do',
        index,
        name: operand.value,
        stream: object,
        ref,
        matrix,
        resources,
        clipBox: bbox ? intersectBox(state.clipBox, transformBox(matrix, normaliseBox(bbox))) : state.clipBox,
        state,
      };
    }
    return null;
  }

  inlineImage(operation, index) {
    const dictionary = operation.dict;
    const mask = dictionary.get('IM') ?? dictionary.get('ImageMask');
    return {
      kind: 'inline-image',
      op: 'BI',
      index,
      dict: dictionary,
      box: transformBox(this.state.ctm, [0, 0, 1, 1]),
      isMask: mask === true,
      state: this.state,
    };
  }

  shading(operand, index) {
    if (!isName(operand)) return null;
    const { object } = this.resource('Shading', operand.value);
    if (!object) return null;
    const state = this.state;
    const ownBox = getNumbers(this.context, object, 'BBox', null);
    let box = state.clipBox ? [...state.clipBox] : null;
    if (ownBox) box = intersectBox(box, transformBox(state.ctm, normaliseBox(ownBox)));
    return {
      kind: 'shading',
      op: 'sh',
      index,
      name: operand.value,
      shading: object,
      box: box ?? emptyBox(),
      clipPath: state.clipPath,
      clipEvenOdd: state.clipEvenOdd,
      state,
    };
  }
}

// ---------------------------------------------------------------- helpers

function numberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normaliseBox([x0, y0, x1, y1]) {
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
}

function readDash(value) {
  if (!Array.isArray(value)) return undefined;
  const [array, phase] = value;
  if (!Array.isArray(array)) return undefined;
  return [array.filter((item) => typeof item === 'number'), typeof phase === 'number' ? phase : 0];
}

// Shape of a path event, worked out once and remembered.
export function shapeOf(event) {
  if (!event.shape) event.shape = analysePath(event.path, event.matrix, event.paint.fill);
  return event.shape;
}

// The fill or stroke colour of the current state as sRGB, or null for patterns.
export function currentRgb(state, target) {
  if (state[`${target}Pattern`]) return null;
  const space = state[`${target}Space`];
  return space.toRgb(state[`${target}Values`]);
}

export function isInvisibleColour(state, target) {
  return state[`${target}Space`]?.invisible === true;
}

