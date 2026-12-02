// tools/make-fixtures.mjs
//
// Builds the small test PDFs in fixtures/generated/ (npm run fixtures).
// Most are written by hand with pdf-lib, operation by operation, so each one
// contains exactly the case it tests: coloured text, bands, rules, gradients,
// transparency, Type 3 fonts, images, forms, charts, unusual colour spaces.
// One is an HTML lesson printed by Chromium, which writes PDFs the same way
// Two's Chrome does, so the engine is also tested on realistic output.
// The results are committed; regenerate them only when a fixture changes.

import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, PDFHexString, StandardFonts } from '../vendor/pdf-lib/pdf-lib.esm.min.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const outFolder = join(root, 'fixtures', 'generated');
const A4 = [595.28, 841.89];
const FIXED_DATE = new Date('2026-01-01T00:00:00Z');

// ---------------------------------------------------------------- helpers

async function newDocument() {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.setCreationDate(FIXED_DATE);
  doc.setModificationDate(FIXED_DATE);
  doc.setProducer('BW Print fixtures');
  const fonts = {
    F1: await doc.embedFont(StandardFonts.Helvetica),
    F2: await doc.embedFont(StandardFonts.HelveticaBold),
  };
  return { doc, fonts };
}

// Adds a page with a raw content stream and resources.
function addPage(doc, fonts, content, resources = {}, size = A4) {
  const page = doc.addPage(size);
  const fontRefs = Object.fromEntries(Object.entries(fonts).map(([key, font]) => [key, font.ref]));
  page.node.set(PDFName.of('Resources'), doc.context.obj({ ...resources, Font: { ...fontRefs, ...(resources.Font ?? {}) } }));
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(content)));
  return page;
}

async function save(doc, name) {
  const bytes = await doc.save({ useObjectStreams: false });
  writeFileSync(join(outFolder, name), bytes);
  console.log(`  ${name} (${bytes.length} bytes)`);
}

const text = (font, size, x, y, string, colour = '0 g') => `BT ${colour} /${font} ${size} Tf ${x} ${y} Td (${string}) Tj ET`;

// A circular arc from angle a0 to a1 (radians) as Bézier curves, starting
// with a line from the current point: used for pie slices.
function arc(cx, cy, r, a0, a1) {
  const parts = [];
  const steps = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 2)));
  const delta = (a1 - a0) / steps;
  const k = (4 / 3) * Math.tan(delta / 4);
  let angle = a0;
  const point = (a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  parts.push(`${point(a0).map(fmt).join(' ')} l`);
  for (let step = 0; step < steps; step += 1) {
    const [x0, y0] = point(angle);
    const [x3, y3] = point(angle + delta);
    const c1 = [x0 - k * r * Math.sin(angle), y0 + k * r * Math.cos(angle)];
    const c2 = [x3 + k * r * Math.sin(angle + delta), y3 - k * r * Math.cos(angle + delta)];
    parts.push(`${[...c1, ...c2, x3, y3].map(fmt).join(' ')} c`);
    angle += delta;
  }
  return parts.join(' ');
}

function circle(cx, cy, r) {
  return `${fmt(cx + r)} ${fmt(cy)} m ${arc(cx, cy, r, 0, 2 * Math.PI).replace(/^[^l]*l /, '')} h`;
}

function roundedRect(x, y, w, h, r) {
  const k = 0.5523 * r;
  return [
    `${x + r} ${y} m`, `${x + w - r} ${y} l`, `${x + w - r + k} ${y} ${x + w} ${y + r - k} ${x + w} ${y + r} c`,
    `${x + w} ${y + h - r} l`, `${x + w} ${y + h - r + k} ${x + w - r + k} ${y + h} ${x + w - r} ${y + h} c`,
    `${x + r} ${y + h} l`, `${x + r - k} ${y + h} ${x} ${y + h - r + k} ${x} ${y + h - r} c`,
    `${x} ${y + r} l`, `${x} ${y + r - k} ${x + r - k} ${y} ${x + r} ${y} c h`,
  ].join(' ');
}

const fmt = (value) => String(Math.round(value * 1000) / 1000);

// Raw pixel images.
function rgbGradientPixels(width, height) {
  const pixels = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 3;
      pixels[offset] = Math.round((255 * x) / (width - 1));
      pixels[offset + 1] = Math.round((255 * y) / (height - 1));
      pixels[offset + 2] = 160;
    }
  }
  return pixels;
}

function imageStream(doc, pixels, extra) {
  return doc.context.register(doc.context.flateStream(pixels, { Type: 'XObject', Subtype: 'Image', BitsPerComponent: 8, ...extra }));
}

// ---------------------------------------------------------------- fixtures

async function lessonBasics() {
  const { doc, fonts } = await newDocument();
  const page1 = [
    // White page background, as Chrome paints it.
    '1 g 0 0 595.28 841.89 re f',
    // A full-width heading band (dark teal) with white text on it.
    '0.05 0.45 0.5 rg 0 760 595.28 60 re f',
    text('F2', 24, 40, 780, 'Unit 4: Comparing Charts', '1 g'),
    // Coloured heading and body text in several colours and greys.
    text('F2', 16, 40, 720, 'Warm-up questions', '0.85 0.3 0.1 rg'),
    text('F1', 11, 40, 700, 'Read the text and answer the questions below.', '0.2 0.2 0.2 rg'),
    text('F1', 11, 40, 684, 'Light grey note: this caption is very light.', '0.7 g'),
    text('F1', 11, 40, 668, 'A blue instruction line for students.', '0.1 0.3 0.9 rg'),
    // A full-width rule drawn as a thin filled rectangle (CSS border).
    '0.3 0.6 0.9 rg 40 650 515 0.75 re f',
    // A highlighted word: yellow background hugging one line of text.
    '1 0.9 0.2 rg 38 626 64 15 re f',
    text('F1', 11, 40, 630, 'important vocabulary', '0 g'),
    // A rounded callout box with text inside (CSS border-radius), with a left border.
    '0.98 0.95 0.8 rg', roundedRect(40, 540, 300, 60, 8), 'f',
    '0.95 0.6 0.1 rg 40 540 4 60 re f',
    text('F2', 12, 52, 580, 'Tip', '0.6 0.35 0 rg'),
    text('F1', 11, 52, 560, 'Use the key to read each slice of the pie.', '0 g'),
    // Round coloured bullets with list items.
    '0.9 0.2 0.3 rg', circle(46, 504, 3), 'f', text('F1', 11, 56, 500, 'First point'),
    '0.9 0.2 0.3 rg', circle(46, 486, 3), 'f', text('F1', 11, 56, 482, 'Second point'),
    // A numbered badge: coloured circle with a white number on it.
    '0.2 0.5 0.8 rg', circle(380, 504, 9), 'f', text('F2', 11, 377, 500, '1', '1 g'),
    // A tinted box with a coloured CSS border drawn as four thin rectangles.
    '0.9 0.95 1 rg 40 380 515 80 re f',
    '0.2 0.4 0.8 rg 40 459 515 1 re f 40 380 515 1 re f 40 380 1 80 re f 554 380 1 80 re f',
    text('F1', 11, 52, 430, 'Boxed exercise: write three sentences about the chart.', '0 g'),
  ].join('\n');
  addPage(doc, fonts, page1);

  // Page 2: a table with zebra stripes, a header row and row rules.
  const rows = [];
  rows.push('0.1 0.35 0.6 rg 40 700 515 22 re f');
  rows.push(text('F2', 11, 48, 707, 'Country', '1 g'), text('F2', 11, 300, 707, 'Population', '1 g'));
  for (let row = 0; row < 6; row += 1) {
    const y = 678 - row * 22;
    if (row % 2 === 1) rows.push(`0.92 0.95 1 rg 40 ${y} 515 22 re f`);
    rows.push(text('F1', 11, 48, y + 7, `Country ${row + 1}`), text('F1', 11, 300, y + 7, `${(row + 1) * 7} million`));
    rows.push(`0.75 0.8 0.85 rg 40 ${y} 515 0.5 re f`);
  }
  addPage(doc, fonts, rows.join('\n'));
  await save(doc, 'lesson-basics.pdf');
}

async function lines() {
  const { doc, fonts } = await newDocument();
  const thinState = doc.context.obj({ Type: 'ExtGState', LW: 0.2 });
  const content = [
    text('F2', 14, 40, 800, 'Lines and strokes'),
    '0 0 0 RG 0 w 40 780 m 300 780 l S',
    '0.9 0.1 0.1 RG 0.25 w 40 760 m 300 760 l S',
    '0.1 0.6 0.2 RG 2 w 40 740 m 300 740 l S',
    '0.2 0.2 0.9 RG 1 w [4 2] 0 d 40 720 m 300 720 l S [] 0 d',
    '/GS1 gs 0.5 0.2 0.7 RG 40 700 m 300 700 l S',
    // Chrome-style user space: 1 px = 0.75 pt, y flipped; a 0.5 px stroke is 0.375 pt.
    'q 0.75 0 0 -0.75 0 841.89 cm 0.3 0.3 0.3 RG 0.5 w 53.3 200 m 400 200 l S Q',
    // A white stroke used as a separator stays white.
    '0.2 0.5 0.8 rg 40 600 200 40 re f 1 1 1 RG 2 w 140 600 m 140 640 l S',
    // An underline drawn as a filled hairline.
    text('F1', 11, 40, 570, 'Underlined words'),
    '0 0 1 rg 40 567 85 0.3 re f',
  ].join('\n');
  addPage(doc, fonts, content, { ExtGState: { GS1: thinState } });
  await save(doc, 'lines.pdf');
}

async function gradients() {
  const { doc, fonts } = await newDocument();
  const axial = doc.context.obj({
    ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [40, 0, 555, 0], Extend: [true, true],
    Function: { FunctionType: 2, Domain: [0, 1], C0: [0.1, 0.4, 0.9], C1: [0.6, 0.2, 0.8], N: 1 },
  });
  const axialRef = doc.context.register(axial);
  const radial = doc.context.register(doc.context.obj({
    ShadingType: 3, ColorSpace: 'DeviceRGB', Coords: [0, 0, 0, 0, 0, 1], Extend: [true, true],
    Function: { FunctionType: 2, Domain: [0, 1], C0: [1, 0.9, 0.3], C1: [0.9, 0.4, 0.1], N: 1 },
  }));
  const pattern = doc.context.register(doc.context.obj({ Type: 'Pattern', PatternType: 2, Shading: axialRef, Matrix: [1, 0, 0, 1, 0, 0] }));
  const content = [
    // A gradient band filled through a shading pattern, with white text on it.
    '/Pattern cs /P0 scn 40 740 515 50 re f',
    text('F2', 18, 52, 758, 'Gradient heading', '1 g'),
    // A gradient painted with "sh" inside a clipping rectangle (Word style).
    'q 40 600 250 100 re W n 125 0 0 50 165 650 cm /Sh1 sh Q',
    text('F1', 11, 52, 640, 'Text on a radial gradient'),
    text('F1', 11, 40, 560, 'Plain text after the gradients.'),
  ].join('\n');
  addPage(doc, fonts, content, { Pattern: { P0: pattern }, Shading: { Sh1: radial } });
  await save(doc, 'gradients.pdf');
}

async function transparency() {
  const { doc, fonts } = await newDocument();
  const light = doc.context.obj({ Type: 'ExtGState', ca: 0.25, CA: 0.25 });
  const half = doc.context.obj({ Type: 'ExtGState', ca: 0.5, BM: 'Multiply' });
  const image = imageStream(doc, rgbGradientPixels(32, 32), { Width: 32, Height: 32, ColorSpace: 'DeviceRGB' });
  const content = [
    'q /GS1 gs 0.1 0.3 0.9 rg 40 700 515 80 re f Q',
    text('F1', 12, 52, 735, 'Text on a 25% blue box'),
    'q /GS2 gs', text('F1', 12, 40, 660, 'Half-transparent text', '0 0 0 rg'), 'Q',
    'q /GS2 gs 200 0 0 120 40 480 cm /Im1 Do Q',
  ].join('\n');
  addPage(doc, fonts, content, { ExtGState: { GS1: light, GS2: half }, XObject: { Im1: image } });
  await save(doc, 'transparency.pdf');
}

async function type3Fonts() {
  const { doc, fonts } = await newDocument();
  const context = doc.context;
  const glyph = (body) => context.register(context.flateStream(body));
  // d1 glyphs take the text colour; widths are 600/1000 em.
  const d1Procs = {
    A: glyph('600 0 0 0 600 700 d1 0 0 m 300 700 l 600 0 l 450 0 l 300 350 l 150 0 l h f'),
    B: glyph('600 0 0 0 600 700 d1 50 0 500 700 re f'),
    space: glyph('300 0 0 0 0 0 d1'),
  };
  const widths = new Array(35).fill(0);
  widths[0] = 300; // space (32)
  widths[33] = 600; // A (65)
  widths[34] = 600; // B (66)
  const d1Font = context.obj({
    Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 600, 700], FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    CharProcs: d1Procs, FirstChar: 32, LastChar: 66, Widths: widths,
    Encoding: { Type: 'Encoding', Differences: [32, PDFName.of('space'), 65, PDFName.of('A'), PDFName.of('B')] },
    Resources: {},
  });
  // A d0 glyph carries its own colour (like an emoji): a red square.
  const d0Procs = { A: glyph('700 0 d0 0.9 0.1 0.1 rg 0 0 700 700 re f 0 0 0.8 RG 40 w 100 100 m 600 600 l S') };
  const d0Font = context.obj({
    Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 700, 700], FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    CharProcs: d0Procs, FirstChar: 65, LastChar: 65, Widths: [700],
    Encoding: { Type: 'Encoding', Differences: [65, PDFName.of('A')] }, Resources: {},
  });
  const content = [
    text('F1', 12, 40, 800, 'Type 3 text follows.'),
    'BT 0.8 0.1 0.4 rg /T3 24 Tf 40 740 Td (ABBA BAA) Tj ET',
    'BT 0.6 g /T3 18 Tf 40 700 Td (AB) Tj ET',
    'BT /T0 24 Tf 40 640 Td (AAA) Tj ET',
  ].join('\n');
  addPage(doc, fonts, content, { Font: { T3: context.register(d1Font), T0: context.register(d0Font) } });
  await save(doc, 'type3.pdf');
}

async function images(jpegBytes) {
  const { doc, fonts } = await newDocument();
  const context = doc.context;
  const rgb = imageStream(doc, rgbGradientPixels(40, 30), { Width: 40, Height: 30, ColorSpace: 'DeviceRGB' });
  const grey = imageStream(doc, Uint8Array.from({ length: 64 }, (_, i) => i * 4), { Width: 8, Height: 8, ColorSpace: 'DeviceGray' });
  const palette = PDFHexString.of('ff0000' + '00a000' + '0000ff' + 'ffff00');
  const indexed = imageStream(doc, Uint8Array.from({ length: 16 }, (_, i) => i % 4), {
    Width: 4, Height: 4, ColorSpace: context.obj([PDFName.of('Indexed'), PDFName.of('DeviceRGB'), 3, palette]),
  });
  const cmyk = imageStream(doc, Uint8Array.from({ length: 4 * 4 * 4 }, (_, i) => (i % 4 === 3 ? 0 : (i * 37) % 255)), {
    Width: 4, Height: 4, ColorSpace: 'DeviceCMYK',
  });
  const smask = imageStream(doc, Uint8Array.from({ length: 40 * 30 }, (_, i) => (i % 40) * 6), { Width: 40, Height: 30, ColorSpace: 'DeviceGray' });
  const masked = imageStream(doc, rgbGradientPixels(40, 30), { Width: 40, Height: 30, ColorSpace: 'DeviceRGB', SMask: smask });
  const stencil = imageStream(doc, Uint8Array.from([0xf0, 0x0f, 0xf0, 0x0f, 0xf0, 0x0f, 0xf0, 0x0f]), {
    Width: 8, Height: 8, ImageMask: true, BitsPerComponent: 1,
  });
  const jpeg = context.register(context.stream(jpegBytes, {
    Type: 'XObject', Subtype: 'Image', Width: 64, Height: 48, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode',
  }));
  // Inline image: 3 x 2 RGB, uncompressed.
  const inline = 'BI /W 3 /H 2 /BPC 8 /CS /RGB ID \xff\x00\x00\x00\xff\x00\x00\x00\xff\xff\xff\x00\x00\xff\xff\xff\x00\xff\nEI';
  const content = [
    text('F2', 14, 40, 800, 'Images'),
    'q 160 0 0 120 40 660 cm /Rgb Do Q',
    'q 80 0 0 80 220 660 cm /Grey Do Q',
    'q 80 0 0 80 320 660 cm /Idx Do Q',
    'q 80 0 0 80 420 660 cm /Cmyk Do Q',
    'q 160 0 0 120 40 500 cm /Masked Do Q',
    'q 0.9 0.2 0.2 rg 60 0 0 60 220 520 cm /Stencil Do Q',
    'q 160 0 0 120 300 500 cm /Jpeg Do Q',
    text('F2', 14, 320, 550, 'White title on a photo', '1 g'),
    `q 90 0 0 60 40 400 cm ${inline} Q`,
  ].join('\n');
  addPage(doc, fonts, content, {
    XObject: { Rgb: rgb, Grey: grey, Idx: indexed, Cmyk: cmyk, Masked: masked, Stencil: stencil, Jpeg: jpeg },
  });
  await save(doc, 'images.pdf');
}

async function forms() {
  const { doc, fonts } = await newDocument();
  const context = doc.context;
  const inner = context.register(context.flateStream('0.9 0.5 0.1 rg 0 0 20 20 re f', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 20], Resources: {},
  }));
  const form = context.register(context.flateStream([
    '0.2 0.7 0.4 rg 0 0 100 50 re f',
    '0 0 0.8 RG 0.3 w 0 0 m 100 50 l S',
    'BT 1 0 0 rg /F1 10 Tf 5 20 Td (In a form) Tj ET',
    'q 1 0 0 1 70 5 cm /Inner Do Q',
  ].join('\n'), {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 50],
    Resources: { Font: { F1: fonts.F1.ref }, XObject: { Inner: inner } },
  }));
  const content = [
    text('F2', 14, 40, 800, 'Forms'),
    'q 1 0 0 1 40 700 cm /Fm1 Do Q',
    'q 2 0 0 2 200 650 cm /Fm1 Do Q',
  ].join('\n');
  addPage(doc, fonts, content, { XObject: { Fm1: form } });
  await save(doc, 'forms.pdf');
}

async function charts() {
  const { doc, fonts } = await newDocument();
  const series = [['0.26 0.52 0.96', 'Reading', 0.4], ['0.92 0.26 0.21', 'Writing', 0.25], ['0.98 0.74 0.02', 'Listening', 0.2], ['0.2 0.66 0.33', 'Speaking', 0.15]];
  const parts = [text('F2', 14, 40, 800, 'How students spend class time')];
  // Pie: wedges from the centre, each with a percentage label inside.
  let angle = Math.PI / 2;
  for (const [colour, , share] of series) {
    const next = angle - share * 2 * Math.PI;
    parts.push(`${colour} rg 160 640 m ${arc(160, 640, 90, angle, next)} h f`);
    const middle = (angle + next) / 2;
    parts.push(text('F1', 10, fmt(150 + 55 * Math.cos(middle)), fmt(636 + 55 * Math.sin(middle)), `${share * 100}%`));
    angle = next;
  }
  // Legend: swatches with labels to their right.
  series.forEach(([colour, label], index) => {
    const y = 700 - index * 20;
    parts.push(`${colour} rg 290 ${y} 10 10 re f`, text('F1', 10, 306, y + 1, label));
  });
  // Bars in the same colours.
  series.forEach(([colour, , share], index) => {
    parts.push(`${colour} rg ${60 + index * 60} 360 40 ${fmt(share * 400)} re f`);
  });
  parts.push('0 0 0 RG 0.5 w 50 360 m 300 360 l S');
  // Line chart: series as stroked polylines, with legend line samples.
  series.slice(0, 2).forEach(([colour, label], index) => {
    const points = [0, 1, 2, 3, 4].map((step) => `${340 + step * 50} ${380 + ((step * (index + 2) * 17) % 90)}`);
    parts.push(`${colour} RG 1.5 w ${points[0]} m ${points.slice(1).map((point) => `${point} l`).join(' ')} S`);
    parts.push(`${colour} RG 1.5 w 350 ${330 - index * 16} m 370 ${330 - index * 16} l S`, text('F1', 9, 376, 327 - index * 16, label));
  });
  addPage(doc, fonts, parts.join('\n'));
  await save(doc, 'charts.pdf');
}

async function colourSpaces() {
  const { doc, fonts } = await newDocument();
  const context = doc.context;
  const separation = context.obj([PDFName.of('Separation'), PDFName.of('Spot Orange'), PDFName.of('DeviceCMYK'),
    context.obj({ FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 0.6, 0.9, 0], N: 1 })]);
  const postscript = context.register(context.flateStream('{ 0 0 }', { FunctionType: 4, Domain: [0, 1, 0, 1], Range: [0, 1, 0, 1, 0, 1, 0, 1] }));
  const deviceN = context.obj([PDFName.of('DeviceN'), context.obj([PDFName.of('Cyan'), PDFName.of('Magenta')]), PDFName.of('DeviceCMYK'), postscript]);
  const icc = context.register(context.flateStream(new Uint8Array(16), { N: 3, Alternate: 'DeviceRGB' }));
  const iccSpace = context.obj([PDFName.of('ICCBased'), icc]);
  const lab = context.obj([PDFName.of('Lab'), context.obj({ WhitePoint: [0.9505, 1, 1.089], Range: [-100, 100, -100, 100] })]);
  const indexed = context.obj([PDFName.of('Indexed'), PDFName.of('DeviceRGB'), 1, PDFHexString.of('00ff00ff00ff')]);
  const content = [
    text('F2', 14, 40, 800, 'Colour spaces'),
    '/CS1 cs 1 sc 40 700 120 60 re f',
    '/CS2 cs 0.5 0.8 scn 180 700 120 60 re f',
    '/CS3 cs 0.9 0.1 0.5 sc 320 700 120 60 re f',
    '/CS4 cs 60 70 -40 sc 40 600 120 60 re f',
    '/CS5 cs 1 sc 180 600 120 60 re f',
    '0.1 0.8 0.3 0.05 k 320 600 120 60 re f',
    'BT /CS1 cs 0.8 sc /F1 12 Tf 40 560 Td (Spot colour text) Tj ET',
  ].join('\n');
  addPage(doc, fonts, content, { ColorSpace: { CS1: separation, CS2: deviceN, CS3: iccSpace, CS4: lab, CS5: indexed } });
  await save(doc, 'colour-spaces.pdf');
}

// ---------------------------------------------------------------- Chromium

const LESSON_HTML = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><style>
  body { font-family: sans-serif; margin: 32px; color: #222; }
  h1 { background: linear-gradient(90deg, #0b7285, #5f3dc4); color: white; padding: 14px 18px; border-radius: 6px; }
  h2 { color: #e8590c; border-bottom: 2px solid #ffa94d; }
  .tip { background: #fff9db; border-left: 5px solid #fab005; border-radius: 8px; padding: 10px 14px; }
  mark { background: #ffe066; }
  table { border-collapse: collapse; width: 100%; }
  th { background: #1971c2; color: white; text-align: left; padding: 6px; }
  td { padding: 6px; border-bottom: 1px solid #a5d8ff; }
  tr:nth-child(even) td { background: #e7f5ff; }
  .faded { opacity: 0.5; }
  .badge { display: inline-block; width: 22px; height: 22px; border-radius: 50%; background: #c2255c; color: white; text-align: center; line-height: 22px; }
  .light { color: #adb5bd; }
</style></head><body>
<h1>Unit 7: Reading charts</h1>
<p>Look at the chart and answer the questions. Words in <mark>yellow</mark> are new vocabulary.</p>
<p class="light">This line is printed in light grey.</p>
<div class="tip"><strong>Tip:</strong> the largest slice is the most popular activity.</div>
<h2>Activity 1</h2>
<p><span class="badge">1</span> Which activity takes the most time?</p>
<svg width="520" height="180" viewBox="0 0 520 180">
  <path d="M90,90 L90,10 A80,80 0 0,1 166,115 Z" fill="#4285f4"/>
  <path d="M90,90 L166,115 A80,80 0 0,1 43,155 Z" fill="#ea4335"/>
  <path d="M90,90 L43,155 A80,80 0 0,1 90,10 Z" fill="#fbbc04"/>
  <rect x="200" y="30" width="12" height="12" fill="#4285f4"/><text x="218" y="41" font-size="12">Reading</text>
  <rect x="200" y="55" width="12" height="12" fill="#ea4335"/><text x="218" y="66" font-size="12">Writing</text>
  <rect x="200" y="80" width="12" height="12" fill="#fbbc04"/><text x="218" y="91" font-size="12">Listening</text>
  <polyline points="320,150 360,110 400,120 440,60 480,80" fill="none" stroke="#4285f4" stroke-width="2"/>
  <polyline points="320,140 360,140 400,90 440,100 480,40" fill="none" stroke="#ea4335" stroke-width="2"/>
  <line x1="310" y1="160" x2="500" y2="160" stroke="#999" stroke-width="0.5"/>
</svg>
<table><tr><th>Activity</th><th>Minutes</th></tr>
<tr><td>Reading</td><td>20</td></tr><tr><td>Writing</td><td>12</td></tr>
<tr><td>Listening</td><td>10</td></tr><tr><td>Speaking</td><td>8</td></tr></table>
<p class="faded">This paragraph is half transparent.</p>
<p><img alt="Photo" width="200" height="120" src="PHOTO"></p>
</body></html>`;

async function withChromium(work) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    return await work(page);
  } finally {
    await browser.close();
  }
}

async function makeJpeg(page) {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 48;
    const context = canvas.getContext('2d');
    const gradient = context.createLinearGradient(0, 0, 64, 48);
    gradient.addColorStop(0, '#1e88e5');
    gradient.addColorStop(1, '#43a047');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 64, 48);
    context.fillStyle = '#fdd835';
    context.beginPath();
    context.arc(44, 16, 9, 0, Math.PI * 2);
    context.fill();
    return canvas.toDataURL('image/jpeg', 0.9);
  });
  return Uint8Array.from(Buffer.from(dataUrl.split(',')[1], 'base64'));
}

async function chromeLesson(page, jpegBytes) {
  const photo = `data:image/jpeg;base64,${Buffer.from(jpegBytes).toString('base64')}`;
  await page.setContent(LESSON_HTML.replace('PHOTO', photo), { waitUntil: 'load' });
  const bytes = await page.pdf({ format: 'A4', printBackground: true });
  writeFileSync(join(outFolder, 'chrome-lesson.pdf'), bytes);
  console.log(`  chrome-lesson.pdf (${bytes.length} bytes)`);
}

// ---------------------------------------------------------------- scans

// Scanned and photographed pages: a reading passage rendered by Chromium,
// then made to look like a flatbed scan (grey ink, off-white paper) or a
// phone photo (a heavy shadow across one corner, warm paper). Each page also
// gets an invisible OCR text layer, as scanner apps add, which the text check
// must find unchanged. The passage is written for these tests.
const PASSAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; width: 875px; height: 1240px; background: white; font-family: serif; color: black; }
  main { padding: 70px 80px; }
  h1 { font-size: 34px; text-align: center; margin: 0 0 24px; }
  p { font-size: 19px; line-height: 1.45; text-align: justify; margin: 0 0 16px; }
  .label { font-family: sans-serif; font-weight: bold; float: left; margin-right: 12px; }
</style></head><body><main>
  <h1>Green roofs</h1>
  <p><span class="label">A</span>Roofs covered with grass and small plants are now a common sight in many cities. They keep buildings cool in summer, hold back rain water after heavy storms and give birds and insects a place to live.</p>
  <p><span class="label">B</span>Engineers say that a light layer of soil is enough for most plants. The roof must be strong, the water must drain away, and the plants must survive wind and sun without much care.</p>
  <p><span class="label">C</span>Some schools now grow vegetables on their roofs. Students measure the temperature, record the rainfall and compare the results with the plain roofs nearby, which turns the roof into a science lesson.</p>
  <p><span class="label">D</span>Critics point out that green roofs cost more to build. Supporters reply that the savings on energy and repairs pay back the cost within a few years.</p>
</main></body></html>`;

async function passagePixels(page) {
  await page.setViewportSize({ width: 875, height: 1240 });
  await page.setContent(PASSAGE_HTML, { waitUntil: 'load' });
  const png = await page.screenshot({ type: 'png' });
  return `data:image/png;base64,${png.toString('base64')}`;
}

// Turns the clean render into a "scan" in the browser and returns JPEG bytes.
async function fakeScan(page, pngUrl, style) {
  const dataUrl = await page.evaluate(async ({ pngUrl: url, style: kind }) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const { data, width, height } = pixels;
    let seed = 7;
    const noise = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed / 2147483648 - 0.5) * 6; };
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = 4 * (y * width + x);
        const ink = data[index] / 255; // 0 = black text, 1 = white paper
        let light = 1;
        let tint = [1, 1, 1];
        let level;
        if (kind === 'flatbed') {
          level = 0.45 + 0.48 * ink; // grey ink, off-white paper
        } else {
          // A shadow growing towards the bottom-right corner, and warm paper.
          const distance = Math.hypot(x / width - 1, y / height - 1);
          light = 1 - 0.5 * Math.max(0, 1 - distance / 0.75);
          tint = [1, 0.95, 0.84];
          level = 0.25 + 0.7 * ink;
        }
        for (let channel = 0; channel < 3; channel += 1) {
          data[index + channel] = Math.max(0, Math.min(255, 255 * level * light * tint[channel] + noise()));
        }
      }
    }
    context.putImageData(pixels, 0, 0);
    return canvas.toDataURL('image/jpeg', 0.8);
  }, { pngUrl, style });
  return Uint8Array.from(Buffer.from(dataUrl.split(',')[1], 'base64'));
}

const A5 = [419.53, 595.28];
const OCR_LAYER = [
  'BT 3 Tr /F1 16 Tf 170 540 Td (Green roofs) Tj ET',
  'BT 3 Tr /F1 9 Tf 50 505 Td (Roofs covered with grass and small plants are now a common sight in many cities.) Tj ET',
].join('\n');

async function scanPdf(name, jpegs) {
  const { doc, fonts } = await newDocument();
  for (const jpeg of jpegs) {
    const image = await doc.embedJpg(jpeg);
    addPage(doc, fonts, `q ${A5[0]} 0 0 ${A5[1]} 0 0 cm /Scan Do Q\n${OCR_LAYER}`, { XObject: { Scan: image.ref } }, A5);
  }
  await save(doc, name);
}

// A grey scan stored as Flate data with PNG "Up" predictors on every row:
// dark bars stand in for lines of text, under a shadow that darkens the
// right-hand side. It tests the predictor decoding and the shadow removal.
async function flateScan() {
  const width = 600;
  const height = 850;
  const raw = new Uint8Array(height * (width + 1));
  let previous = new Uint8Array(width);
  for (let y = 0; y < height; y += 1) {
    const row = new Uint8Array(width);
    for (let x = 0; x < width; x += 1) {
      const paper = 235 - 110 * (x / width) ** 2; // the shadow
      const isText = y > 80 && y < 780 && y % 40 < 14 && x > 60 && x < 540 && (x % 90) < 75;
      row[x] = Math.round(isText ? paper * 0.45 : paper);
    }
    raw[y * (width + 1)] = 2; // PNG filter "Up"
    for (let x = 0; x < width; x += 1) raw[y * (width + 1) + 1 + x] = (row[x] - previous[x]) & 0xff;
    previous = row;
  }
  const { doc, fonts } = await newDocument();
  const image = doc.context.register(doc.context.stream(deflateSync(raw), {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceGray', BitsPerComponent: 8,
    Filter: 'FlateDecode', DecodeParms: { Predictor: 12, Colors: 1, BitsPerComponent: 8, Columns: width },
  }));
  addPage(doc, fonts, `q ${A5[0]} 0 0 ${A5[1]} 0 0 cm /Scan Do Q`, { XObject: { Scan: image } }, A5);
  await save(doc, 'scan-flate.pdf');
}

// ---------------------------------------------------------------- main

mkdirSync(outFolder, { recursive: true });
console.log('Writing fixtures/generated/:');
await withChromium(async (page) => {
  const jpeg = await makeJpeg(page);
  await lessonBasics();
  await lines();
  await gradients();
  await transparency();
  await type3Fonts();
  await images(jpeg);
  await forms();
  await charts();
  await colourSpaces();
  await chromeLesson(page, jpeg);
  const passage = await passagePixels(page);
  await scanPdf('scan-flatbed.pdf', [await fakeScan(page, passage, 'flatbed')]);
  await scanPdf('scan-photo.pdf', [await fakeScan(page, passage, 'photo')]);
  await flateScan();
});
