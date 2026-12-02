// js/engine/rewrite.js
//
// Pass 3 of a page: write a new content stream that draws the same things in
// black and white. Text, positions and shapes are copied unchanged. What
// changes:
//   - every colour operator (rg, k, scn...) is dropped, and just before each
//     painting operation we set the grey that the rules decided;
//   - line widths are raised where needed, and borders/outlines are added by
//     turning "fill" into "fill and stroke" (f -> B);
//   - gradients drawn with "sh" become a white box with a border;
//   - inline images get a grey colour space; images drawn half-transparent
//     keep their opacity.
//
// Colour settings must come before a path is built (PDF forbids them in the
// middle of one), so path-building operations are held back until the
// painting operator arrives.

import { COLOUR_OPERATORS, Interpreter, PAINT_OPERATORS, PATH_OPERATORS, TEXT_SHOW_OPERATORS } from './interpreter.js';
import { invert } from './geometry.js';
import { pathToOperations } from './paths.js';
import { getDict, PDFName, resolve, toPlain } from './pdfdoc.js';
import { isName, name, operation, pdfString } from './tokenizer.js';

const round = (value) => Math.round(value * 10000) / 10000;

// What the new stream has set so far. `undefined` means "not known", which
// is how every stream starts: a form inherits whatever its caller had.
function unknownOutput() {
  return { fill: undefined, stroke: undefined, lineWidth: undefined, dash: undefined, renderMode: undefined };
}

export function rewriteContent({
  context, ops, resources, matrix, clipBox, caches, streamKey, decisions, onTheFly, extras,
}) {
  const interpreter = new Interpreter({ context, resources, matrix, caches, clipBox });
  const out = [];
  let output = unknownOutput();
  const stack = [];
  let pathBuffer = [];
  let underlines = []; // drawn after the text object ends (paths are not allowed inside one)

  const emit = (op) => out.push(op);
  const flushPath = () => {
    for (const op of pathBuffer) emit(op);
    pathBuffer = [];
  };

  const setFill = (grey) => {
    const key = `g${grey}`;
    if (output.fill === key) return;
    emit(operation('g', [grey]));
    output.fill = key;
  };
  const setStroke = (grey) => {
    const key = `G${grey}`;
    if (output.stroke === key) return;
    emit(operation('G', [grey]));
    output.stroke = key;
  };
  const setLineWidth = (width) => {
    if (output.lineWidth !== undefined && Math.abs(output.lineWidth - width) < 1e-6) return;
    emit(operation('w', [width]));
    output.lineWidth = width;
  };
  const setDash = (array, phase) => {
    const key = `${array.join(',')}|${phase}`;
    if (output.dash === key) return;
    emit(operation('d', [array, phase]));
    output.dash = key;
  };

  // Sets everything a painting decision needs, using the original state for
  // whatever the decision keeps.
  const applyDecision = (decision, state, { usesFill, usesStroke }) => {
    if (usesFill) {
      if (decision.keepFillPattern && state.fillPattern) setFillPattern(state.fillPattern.name);
      else if (typeof decision.fill === 'number') setFill(round(decision.fill));
    }
    if (usesStroke) {
      if (typeof decision.stroke === 'number') setStroke(round(decision.stroke));
      setLineWidth(round(decision.strokeWidth ?? state.lineWidth));
      if (decision.solidDash) setDash([], 0);
      else setDash(state.dash[0], state.dash[1]);
    }
  };

  const setFillPattern = (patternName) => {
    const key = `p${patternName}`;
    if (output.fill === key) return;
    emit(operation('cs', [name('Pattern')]));
    emit(operation('scn', [name(patternName)]));
    output.fill = key;
  };

  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index];
    const event = interpreter.step(op, index);
    const decision = decisions.get(`${streamKey}#${index}`) ?? (event && onTheFly ? onTheFly(event) : undefined);
    const code = op.op;

    if (COLOUR_OPERATORS.has(code)) continue; // colours are set just before painting
    if (PATH_OPERATORS.has(code) || code === 'W' || code === 'W*') {
      pathBuffer.push(op);
      continue;
    }

    if (PAINT_OPERATORS.has(code)) {
      writePainting({ op, event, decision, applyDecision, flushPath, emit });
      continue;
    }
    flushPath(); // a path that is never painted keeps its place

    if (TEXT_SHOW_OPERATORS.has(code)) {
      if (event && decision) {
        const mode = decision.renderMode ?? event.state.renderMode;
        if (output.renderMode !== undefined ? output.renderMode !== mode : mode !== event.state.renderMode) {
          emit(operation('Tr', [mode]));
          output.renderMode = mode;
        }
        applyDecision(decision, event.state, { usesFill: mode !== 3 && mode !== 7, usesStroke: [1, 2, 5, 6].includes(mode) && typeof decision.stroke === 'number' });
        if (decision.underline) underlines.push(underlineFor(event, decision.underline.width));
      }
      emit(op);
      continue;
    }

    switch (code) {
      case 'q':
        stack.push({ ...output });
        emit(op);
        break;
      case 'Q':
        output = stack.pop() ?? unknownOutput();
        emit(op);
        break;
      case 'w':
        output.lineWidth = op.operands[0];
        emit(op);
        break;
      case 'Tr':
        output.renderMode = op.operands[0];
        emit(op);
        break;
      case 'ET':
        emit(op);
        for (const underlineOp of underlineOperations(underlines)) emit(underlineOp);
        underlines = [];
        break;
      case 'd':
        output.dash = Array.isArray(op.operands[0]) ? `${op.operands[0].join(',')}|${op.operands[1] ?? 0}` : undefined;
        emit(op);
        break;
      case 'gs':
        // The graphics state may set the line width or dash: we no longer know them.
        output.lineWidth = undefined;
        output.dash = undefined;
        emit(op);
        break;
      case 'Do':
        writeXObject({ op, event, decision, applyDecision, emit, extras });
        break;
      case 'BI':
        writeInlineImage({ op, event, decision, applyDecision, emit, extras, interpreter });
        break;
      case 'sh':
        writeShading({ op, event, decision, applyDecision, emit });
        break;
      default:
        emit(op);
    }
  }
  flushPath();
  for (const underlineOp of underlineOperations(underlines)) emit(underlineOp);
  return out;
}

// A thin black bar just under a run of text, as a four-cornered shape in user
// space: it follows the text if the text is rotated or slanted.
function underlineFor(event, widthUser) {
  const [a, b, c, d, e, f] = event.textMatrixUser;
  const yAxis = Math.hypot(c, d) || 1;
  const thickness = widthUser / yAxis; // in text space
  const y = event.rise - 0.12 * Math.abs(event.fontSize);
  const corners = [[0, y - thickness / 2], [event.advance, y - thickness / 2], [event.advance, y + thickness / 2], [0, y + thickness / 2]];
  return corners.map(([x, yy]) => [a * x + c * yy + e, b * x + d * yy + f]);
}

function underlineOperations(underlines) {
  if (underlines.length === 0) return [];
  const ops = [operation('q'), operation('g', [0])];
  for (const corners of underlines) {
    ops.push(operation('m', corners[0].map(round)));
    for (const corner of corners.slice(1)) ops.push(operation('l', corner.map(round)));
    ops.push(operation('h'));
  }
  ops.push(operation('f'), operation('Q'));
  return ops;
}

const STROKING = new Set(['S', 's', 'B', 'B*', 'b', 'b*']);
const FILLING = new Set(['f', 'F', 'f*', 'B', 'B*', 'b', 'b*']);

function writePainting({ op, event, decision, applyDecision, flushPath, emit }) {
  if (!event || !decision) {
    flushPath();
    emit(op);
    return;
  }
  if (decision.invisible) {
    flushPath();
    emit(operation('n')); // keeps any clipping path, paints nothing
    return;
  }
  const paint = decision.paint ?? op.op;
  applyDecision(decision, event.state, { usesFill: FILLING.has(paint), usesStroke: STROKING.has(paint) });
  flushPath();
  emit(operation(paint));
}

function writeXObject({ op, event, decision, applyDecision, emit, extras }) {
  if (!event || event.kind !== 'image' || !decision) {
    emit(op);
    return;
  }
  if (event.isMask) {
    applyDecision(decision, event.state, { usesFill: true, usesStroke: false });
    emit(op);
    return;
  }
  // Graphics states are made fully opaque later (index.js); a half-transparent
  // image keeps its opacity through a graphics state of its own.
  const alpha = decision.imageAlpha ?? 1;
  if (alpha < 0.999 && extras) {
    emit(operation('q'));
    emit(operation('gs', [name(extras.alphaState(alpha))]));
    emit(op);
    emit(operation('Q'));
    return;
  }
  emit(op);
}

function writeInlineImage({ op, event, decision, applyDecision, emit, extras, interpreter }) {
  if (!event) {
    emit(op);
    return;
  }
  if (event.isMask) {
    if (decision) applyDecision(decision, event.state, { usesFill: true, usesStroke: false });
    emit(op);
    return;
  }
  const key = op.dict.has('CS') ? 'CS' : 'ColorSpace';
  const space = op.dict.get(key);
  const replacement = extras && space ? extras.inlineGreySpace(space, interpreter) : null;
  if (!replacement) {
    emit(op);
    return;
  }
  const dict = new Map(op.dict);
  dict.set(key, replacement);
  const alpha = decision?.imageAlpha ?? 1;
  if (alpha < 0.999 && extras) {
    emit(operation('q'));
    emit(operation('gs', [name(extras.alphaState(alpha))]));
    emit({ ...op, dict });
    emit(operation('Q'));
    return;
  }
  emit({ ...op, dict });
}

function writeShading({ op, event, decision, applyDecision, emit }) {
  if (!event || !decision || decision.keepShading) {
    emit(op);
    return;
  }
  if (decision.remove || decision.invisible) return;
  if (!decision.replaceShading) {
    emit(op);
    return;
  }
  // Paint the area the gradient filled: its clipping path, or its box.
  const toUser = invert(event.state.ctm);
  const pathOps = event.clipPath
    ? pathToOperations(event.clipPath, toUser)
    : pathToOperations(boxCommands(event.box), toUser);
  if (pathOps.length === 0) return;
  applyDecision(decision, event.state, { usesFill: true, usesStroke: true });
  for (const pathOp of pathOps) emit(pathOp);
  emit(operation(event.clipEvenOdd ? 'B*' : 'B'));
}

function boxCommands([x0, y0, x1, y1]) {
  return [
    { type: 'M', points: [[x0, y0]] },
    { type: 'L', points: [[x1, y0]] },
    { type: 'L', points: [[x1, y1]] },
    { type: 'L', points: [[x0, y1]] },
    { type: 'Z', points: [] },
  ];
}

// ---------------------------------------------------------------- resources

// Adds the graphics states and colour spaces a rewritten stream needs to its
// resources dictionary, under names starting with "BW".
export class ExtraResources {
  constructor(context, resources, greySpaces) {
    this.context = context;
    this.resources = resources;
    this.greySpaces = greySpaces;
  }

  category(key) {
    let group = getDict(this.context, this.resources, key);
    if (!group) {
      group = this.context.obj({});
      this.resources.set(PDFName.of(key), group);
    }
    return group;
  }

  // A graphics state with the given opacity for fills and strokes.
  alphaState(alpha) {
    const key = `BWAlpha${Math.round(alpha * 1000)}`;
    const group = this.category('ExtGState');
    if (!group.has(PDFName.of(key))) {
      group.set(PDFName.of(key), this.context.obj({ Type: 'ExtGState', ca: alpha, CA: alpha }));
    }
    return key;
  }

  // The grey colour space for an inline image (a name added to the
  // resources, or an inline grey palette), or null to leave it.
  inlineGreySpace(space, interpreter) {
    const abbreviations = { G: 'DeviceGray', RGB: 'DeviceRGB', CMYK: 'DeviceCMYK', I: 'Indexed' };
    let plain = space;
    if (isName(space) && abbreviations[space.value]) plain = name(abbreviations[space.value]);
    if (Array.isArray(space) && isName(space[0], 'I')) plain = [name('Indexed'), ...space.slice(1)];
    if (Array.isArray(plain) && isName(plain[1]) && abbreviations[plain[1].value]) {
      plain = [plain[0], name(abbreviations[plain[1].value]), ...plain.slice(2)];
    }
    const lookupNamed = (key) => {
      const { object } = interpreter.resource('ColorSpace', key);
      return object === undefined ? undefined : toPlain(this.context, object);
    };
    const replacement = this.greySpaces.forSpace(plain, lookupNamed);
    if (!replacement) return null;
    const resolved = resolve(this.context, replacement);
    // Inline images may use an Indexed array directly, but other spaces must be named.
    if (Array.isArray(plain) && isName(plain[0], 'Indexed')) {
      const items = resolved.asArray();
      return [name('I'), name('G'), items[2].asNumber(), pdfString(items[3].asBytes(), true)];
    }
    // Named after the replacement object, so one colour space gets one name.
    const key = `BWGrey${replacement.objectNumber ?? 'X'}`;
    const group = this.category('ColorSpace');
    if (!group.has(PDFName.of(key))) group.set(PDFName.of(key), replacement);
    return name(key);
  }
}
