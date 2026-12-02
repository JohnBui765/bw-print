// js/engine/index.js
//
// The engine's front door. `convert` takes the bytes of a PDF and returns the
// bytes of its black-and-white version plus a report. It is a pure function:
// no DOM, no network, so it runs the same in the app's Web Worker and in the
// Node tests.
//
//   const { bytes, report } = await convert(inputBytes, settings, {
//     onProgress: ({ page, pageCount }) => { ... },  // after each page
//     isCancelled: () => false,                       // checked between pages
//   });
//
// Errors are EngineError objects with a `code`:
//   'invalid-pdf'  the file is not a PDF we can read
//   'encrypted'    the PDF is password-protected
//   'cancelled'    isCancelled() returned true
//   'internal'     a bug: the message says what happened
//
// Each page goes through three passes: analyse (analyse.js) records what is
// painted, assignRoles (roles.js) and decide (rules.js) choose the black-and-
// white treatment, and rewriteContent (rewrite.js) writes the new stream.
//
// The report is plain JSON (it crosses from the worker to the page):
// {
//   engine: '0.2.0',
//   settings: { ...the settings used },
//   pageCount: 2,
//   pages: [{ page: 1, width, height, converted: true,
//             kind: 'digital' | 'scan',     // scan: a photographed or scanned page (one big picture)
//             counts: { text, box, line, mark, chart, highlight, stripe, background, image, invisible } }],
//   scan: { pages, cleaned },               // scanned pages found, and those made crisp black and white
//   checks: {
//     structure: { ok, inputPages, outputPages, sizesMatch, orderMatch },
//     text: { ok: null, status: 'pending', pages: [] },  // compareText() fills this in
//     audit: { ok, issues: [{ page, kind, message }] },  // kind: colour | thin-line | light-text | dark-area
//   },
//   fallbacks: [{ page, reason }],                         // raster-fallback pages (M4)
//   labels: [],                                            // hand-placed labels (M5)
//   warnings: [{ page, code, message }],                   // page is null for whole-file warnings
//   palette: [{ colour: '#1a73e8', role, style, uses, area }],
//   images: { painted, converted, colour },
// }

import { PDFDocument } from '../../vendor/pdf-lib/pdf-lib.esm.min.js';
import { analyseContent } from './analyse.js';
import { DEFAULT_SETTINGS, EMPHASIS_MODES, PRESETS } from './config.js';
import { isWhite, luminance, onWhite, toHex } from './colour.js';
import { IDENTITY } from './geometry.js';
import { GreySpaces, convertImages, convertShadings, levelsTone } from './images.js';
import { decodeImageLuma } from './decode.js';
import { SCAN, cleanScan, cleanScanGrey, dpiOf, pngUpRows, scanPictures } from './scan.js';
import { createCaches, currentRgb } from './interpreter.js';
import {
  PDFDict, PDFName, PDFStream, getName, pageBox, pageContentBytes, pageResources, refKey, replaceStreamData,
  resolve, setPageContentBytes, streamData,
} from './pdfdoc.js';
import { ExtraResources, rewriteContent } from './rewrite.js';
import { assignRoles } from './roles.js';
import { decide } from './rules.js';
import { serialize, tokenize } from './tokenizer.js';
import { auditDocument } from '../check/audit.js';

export const ENGINE_VERSION = '0.2.0';

// A cache the app's worker keeps for the file being edited, so moving the
// Lighter/Darker slider does not decode every scanned page again. Pass it as
// hooks.cache; start a new one for a different file.
export function createScanCache() {
  return { images: new Map(), bytes: 0 };
}

export class EngineError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
  }
}

const ROLE_STYLES = {
  photocopy: {
    text: 'black text', box: 'white + border', line: 'black line', mark: 'black', chart: 'light grey + outline',
    highlight: 'white', stripe: 'white', background: 'white', image: 'greyscale', invisible: 'not drawn',
  },
  greyscale: {
    text: 'grey text (60% black or darker)', box: 'grey', line: 'grey line', mark: 'grey', chart: 'grey',
    highlight: 'grey', stripe: 'grey', background: 'white', image: 'greyscale', invisible: 'not drawn',
  },
};

// Fills in missing settings and rejects nonsense values.
export function normaliseSettings(settings = {}) {
  const merged = { ...DEFAULT_SETTINGS, ...settings };
  const number = (value, fallback, low, high) => (Number.isFinite(Number(value)) ? Math.min(high, Math.max(low, Number(value))) : fallback);
  return {
    preset: PRESETS.includes(merged.preset) ? merged.preset : DEFAULT_SETTINGS.preset,
    textDarkness: number(merged.textDarkness, DEFAULT_SETTINGS.textDarkness, 0.6, 1),
    minLineWidth: number(merged.minLineWidth, DEFAULT_SETTINGS.minLineWidth, 0.1, 3),
    emphasis: EMPHASIS_MODES.includes(merged.emphasis) ? merged.emphasis : DEFAULT_SETTINGS.emphasis,
    imageContrast: number(merged.imageContrast, DEFAULT_SETTINGS.imageContrast, 0, 1),
    scanDarkness: number(merged.scanDarkness, DEFAULT_SETTINGS.scanDarkness, 0, 1),
    fallbackDpi: number(merged.fallbackDpi, DEFAULT_SETTINGS.fallbackDpi, 72, 600),
  };
}

export async function convert(inputBytes, settings = {}, hooks = {}) {
  const options = normaliseSettings(settings);
  const document = await loadDocument(inputBytes);
  const context = document.context;
  const pages = document.getPages();
  const inputSizes = pages.map((page) => sizeOf(page));

  const warnings = [];
  const palette = new Map();
  const caches = createCaches();
  const greySpaces = new GreySpaces(context, options.imageContrast);
  const done = { forms: new Set(), type3: new Set() };

  const imageResult = convertImages(context, greySpaces);
  const scanState = { originals: imageResult.originalSpaces, cache: hooks.cache ?? null, done: new Set(), cleaned: 0 };
  if (options.preset === 'greyscale') convertShadings(context, greySpaces);
  if (imageResult.skipped.length > 0) {
    warnings.push({ page: null, code: 'image-left', message: `${imageResult.skipped.length} image(s) use a colour space that was left as it is (Lab or JPEG 2000).` });
  }

  const pageReports = [];
  let paintedImages = 0;
  for (let index = 0; index < pages.length; index += 1) {
    if (hooks.isCancelled?.()) throw new EngineError('cancelled', 'Conversion cancelled.');
    const pageNumber = index + 1;
    const pageReport = { page: pageNumber, ...inputSizes[index], converted: false, kind: 'digital', counts: {} };
    try {
      const result = convertPage({ context, pageNode: pages[index].node, options, caches, greySpaces, done, palette, scanState });
      pageReport.converted = true;
      pageReport.kind = result.kind;
      pageReport.counts = result.counts;
      paintedImages += result.counts.image ?? 0;
      for (const message of result.warnings) warnings.push({ page: pageNumber, ...message });
    } catch (error) {
      if (error instanceof EngineError) throw error;
      warnings.push({ page: pageNumber, code: 'page-left', message: `This page was left in colour because it could not be converted safely (${error?.message ?? error}).` });
    }
    pageReports.push(pageReport);
    hooks.onProgress?.({ page: pageNumber, pageCount: pages.length });
    await new Promise((resolveTick) => setTimeout(resolveTick, 0)); // let progress messages out
  }

  makeOpaque(context);
  let outputBytes;
  try {
    outputBytes = await document.save({ updateFieldAppearances: false });
  } catch (error) {
    throw new EngineError('internal', `The converted PDF could not be written (${error?.message ?? error}).`);
  }

  const structure = await checkStructure(outputBytes, inputSizes);
  const audit = await auditDocument(outputBytes);
  return {
    bytes: outputBytes,
    report: {
      engine: ENGINE_VERSION,
      settings: options,
      pageCount: pages.length,
      pages: pageReports,
      checks: { structure, text: { ok: null, status: 'pending', pages: [] }, audit },
      fallbacks: [],
      labels: [],
      warnings,
      palette: summarisePalette(palette, options.preset),
      images: { painted: paintedImages, converted: imageResult.converted, colour: imageResult.colour },
      scan: { pages: pageReports.filter((page) => page.kind === 'scan').length, cleaned: scanState.cleaned },
    },
  };
}

// Loads a PDF with pdf-lib and turns its exceptions into EngineErrors.
export async function loadDocument(bytes) {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (error) {
    if (/encrypt/i.test(error?.message ?? '')) {
      throw new EngineError('encrypted', 'This PDF is password-protected, so it cannot be changed.');
    }
    throw new EngineError('invalid-pdf', `This file could not be read as a PDF (${error?.message ?? error}).`);
  }
}

function sizeOf(page) {
  const { width, height } = page.getSize();
  return { width: Math.round(width * 100) / 100, height: Math.round(height * 100) / 100, rotation: page.getRotation().angle };
}

// ---------------------------------------------------------------- one page

function convertPage({ context, pageNode, options, caches, greySpaces, done, palette, scanState }) {
  const resources = pageResources(context, pageNode);
  const box = pageBox(context, pageNode);
  const ops = tokenize(pageContentBytes(context, pageNode));

  // Pass 1 and 2: what is on the page, and what each thing is.
  const analysis = analyseContent({ context, ops, resources, matrix: IDENTITY, clipBox: null, caches, seenForms: done.forms });
  assignRoles(analysis.records, box);

  // Scanned and photographed pages: clean up their pictures (scan.js).
  const warnings = [];
  const pictures = scanPictures(analysis.records, box);
  for (const picture of pictures) treatScanPicture({ context, picture, options, greySpaces, scanState, warnings });

  const decisions = new Map();
  const counts = {};
  for (const record of analysis.records) {
    record.op = opOf(ops, analysis.forms, record.key);
    decisions.set(record.key, decide(record, options));
    counts[record.role] = (counts[record.role] ?? 0) + 1;
    addToPalette(palette, record);
  }

  // Pass 3: rewrite the page and the forms it drew for the first time.
  const extras = new ExtraResources(context, resources, greySpaces);
  const pageOps = rewriteContent({ context, ops, resources, matrix: IDENTITY, clipBox: null, caches, streamKey: 'page', decisions, extras });
  setPageContentBytes(context, pageNode, serialize(pageOps));

  for (const form of analysis.forms) {
    const formExtras = new ExtraResources(context, form.resources, greySpaces);
    const formOps = rewriteContent({
      context, ops: form.ops, resources: form.resources, matrix: form.matrix, clipBox: form.clipBox,
      caches, streamKey: form.key, decisions, extras: formExtras,
    });
    replaceStreamData(context, form.ref, form.stream, serialize(formOps));
  }

  for (const font of analysis.type3Fonts) convertColouredGlyphs({ context, font, caches, greySpaces, done });
  if (analysis.records.some((record) => record.softMask)) {
    warnings.push({ code: 'soft-mask', message: 'Uses soft masks (fades); they were kept as they are.' });
  }
  return { counts, warnings, kind: pictures.length > 0 ? 'scan' : 'digital' };
}

// ---------------------------------------------------------------- scanned pages

// The picture is decoded and cleaned up (shadows and paper tint removed):
// B&W replaces it with a crisp 1-bit image, Greyscale with an 8-bit grey one
// whose ink is darker and paper whiter. A picture that can't be decoded only
// gets the "levels" curve through its colour space. Pictures that are
// already black and white (CCITT, JBIG2, 1-bit) are left.
function treatScanPicture({ context, picture, options, greySpaces, scanState, warnings }) {
  const id = picture.ref.toString();
  if (scanState.done.has(id)) return;
  scanState.done.add(id);
  const stream = context.lookup(picture.ref);
  const plain = scanState.originals.get(id);
  if (!(stream instanceof PDFStream) || !plain) return;
  const filter = getName(context, stream, 'Filter');
  const bits = stream.dict.get(PDFName.of('BitsPerComponent'))?.asNumber?.();
  if (filter === 'CCITTFaxDecode' || filter === 'JBIG2Decode' || bits === 1) return;

  const image = decodePicture(context, picture.ref, stream, plain, scanState.cache);
  if (image) {
    const dpi = dpiOf(picture, image);
    if (options.preset === 'photocopy') replaceWithBitmap(context, picture.ref, stream, cleanScan(image, dpi, options.scanDarkness));
    else replaceWithGrey(context, picture.ref, stream, cleanScanGrey(image, dpi, options.scanDarkness));
    scanState.cleaned += 1;
    return;
  }
  warnings.push({ code: 'scan-not-cleaned', message: 'A scanned picture is in a format BW Print can’t clean up yet (for example JPEG 2000), so it was only darkened.' });
  const replacement = greySpaces.forSpace(plain, undefined, levelsTone(options.scanDarkness));
  if (replacement) stream.dict.set(PDFName.of('ColorSpace'), replacement);
}

// Decoding is the slow part; the app's worker keeps decoded pictures of the
// file being edited (hooks.cache), so moving the slider is quick.
function decodePicture(context, ref, stream, plain, cache) {
  const key = `${ref.toString()}|${stream.contents?.length ?? 0}`;
  if (cache?.images.has(key)) return cache.images.get(key);
  const image = decodeImageLuma(context, stream, plain);
  if (image && cache && cache.bytes + image.luma.length <= SCAN.cacheBudget) {
    cache.images.set(key, image);
    cache.bytes += image.luma.length;
  }
  return image;
}

// Puts a cleaned picture in place of the original, under the same
// reference, so the page draws it at exactly the same place and size.
function replacePicture(context, ref, stream, data, dictionary) {
  const replacement = context.flateStream(data, { Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceGray', ...dictionary });
  const softMask = stream.dict.get(PDFName.of('SMask'));
  if (softMask) replacement.dict.set(PDFName.of('SMask'), softMask);
  context.assign(ref, replacement);
}

function replaceWithBitmap(context, ref, stream, cleaned) {
  replacePicture(context, ref, stream, cleaned.bits, {
    Width: cleaned.width, Height: cleaned.height, BitsPerComponent: 1, Interpolate: false,
  });
}

function replaceWithGrey(context, ref, stream, cleaned) {
  replacePicture(context, ref, stream, pngUpRows(cleaned.grey, cleaned.width, cleaned.height), {
    Width: cleaned.width, Height: cleaned.height, BitsPerComponent: 8,
    DecodeParms: { Predictor: 12, Colors: 1, BitsPerComponent: 8, Columns: cleaned.width },
  });
}

// The painting operator behind a record key such as "page#12" or "form:5 0#3".
function opOf(pageOps, forms, key) {
  const [streamKey, index] = splitKey(key);
  const ops = streamKey === 'page' ? pageOps : forms.find((form) => form.key === streamKey)?.ops;
  return ops?.[index]?.op;
}

function splitKey(key) {
  const position = key.lastIndexOf('#');
  return [key.slice(0, position), Number(key.slice(position + 1))];
}

// Type 3 glyphs that carry their own colours (they start with "d0", often
// emoji or little pictures) are turned to greyscale like images. Glyphs that
// start with "d1" take the text colour and are left alone.
function convertColouredGlyphs({ context, font, caches, greySpaces, done }) {
  const charProcs = font.type3?.charProcs;
  if (!(charProcs instanceof PDFDict) || done.type3.has(charProcs)) return;
  done.type3.add(charProcs);
  const resources = font.type3.resources ?? context.obj({});
  for (const [, ref] of charProcs.entries()) {
    const stream = resolve(context, ref);
    if (!(stream instanceof PDFStream)) continue;
    let ops;
    try {
      ops = tokenize(streamData(stream));
    } catch {
      continue;
    }
    if (ops[0]?.op !== 'd0') continue;
    const extras = new ExtraResources(context, resources, greySpaces);
    const newOps = rewriteContent({
      context, ops, resources, matrix: IDENTITY, clipBox: null, caches,
      streamKey: `glyph:${refKey(ref)}`, decisions: new Map(), onTheFly: glyphDecision, extras,
    });
    replaceStreamData(context, ref, stream, serialize(newOps));
  }
}

function glyphDecision(event) {
  const grey = (target, alpha) => {
    const rgb = currentRgb(event.state, target);
    return rgb ? Math.round(luminance(onWhite(rgb, alpha)) * 10000) / 10000 : undefined;
  };
  if (event.kind === 'path') return { fill: grey('fill', event.state.fillAlpha), stroke: grey('stroke', event.state.strokeAlpha) };
  if (event.kind === 'text') return { fill: grey('fill', event.state.fillAlpha), stroke: grey('stroke', event.state.strokeAlpha) };
  if (event.kind === 'image' || event.kind === 'inline-image') return event.isMask ? { fill: grey('fill', 1) } : { imageAlpha: 1 };
  return undefined;
}

// Opacity is flattened by the rules (colours are mixed with white), so every
// graphics state becomes fully opaque with normal blending. Soft masks stay.
function makeOpaque(context) {
  for (const [, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    // Graphics states are typed ExtGState, or untyped dictionaries with ca/CA.
    // Annotations also carry /CA but always have a /Subtype: they are left alone.
    const type = getName(context, object, 'Type');
    const hasAlpha = object.has(PDFName.of('ca')) || object.has(PDFName.of('CA'));
    const looksLikeState = type === 'ExtGState' || (!type && hasAlpha && !object.has(PDFName.of('Subtype')));
    if (!looksLikeState || object.has(PDFName.of('ShadingType')) || object.has(PDFName.of('PatternType'))) continue;
    if (object.has(PDFName.of('ca'))) object.set(PDFName.of('ca'), context.obj(1));
    if (object.has(PDFName.of('CA'))) object.set(PDFName.of('CA'), context.obj(1));
    if (object.has(PDFName.of('BM'))) object.set(PDFName.of('BM'), PDFName.of('Normal'));
  }
  // Graphics states written directly inside resource dictionaries.
  for (const [, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    const states = resolve(context, object.get(PDFName.of('ExtGState')));
    if (!(states instanceof PDFDict)) continue;
    for (const [key, value] of states.entries()) {
      if (!(value instanceof PDFDict)) continue;
      if (key.decodeText().startsWith('BWAlpha')) continue; // our own image opacities
      if (value.has(PDFName.of('ca'))) value.set(PDFName.of('ca'), context.obj(1));
      if (value.has(PDFName.of('CA'))) value.set(PDFName.of('CA'), context.obj(1));
      if (value.has(PDFName.of('BM'))) value.set(PDFName.of('BM'), PDFName.of('Normal'));
    }
  }
}

// ---------------------------------------------------------------- report

function addToPalette(palette, record) {
  const paint = record.fill ?? record.stroke;
  const rgb = paint?.originalRgb;
  if (!rgb || isWhite(rgb) || record.role === 'invisible') return;
  const colour = toHex(rgb);
  const entry = palette.get(colour) ?? { colour, uses: 0, area: 0, roles: {} };
  entry.uses += 1;
  entry.area += record.kind === 'text' ? 0 : record.area;
  entry.roles[record.role] = (entry.roles[record.role] ?? 0) + 1;
  palette.set(colour, entry);
}

function summarisePalette(palette, preset) {
  const styles = ROLE_STYLES[preset] ?? ROLE_STYLES.photocopy;
  return [...palette.values()]
    .map((entry) => {
      const role = Object.entries(entry.roles).sort((a, b) => b[1] - a[1])[0][0];
      return { colour: entry.colour, role, style: styles[role] ?? role, uses: entry.uses, area: Math.round(entry.area) };
    })
    .sort((a, b) => b.area - a.area || b.uses - a.uses)
    .slice(0, 32);
}

async function checkStructure(outputBytes, inputSizes) {
  try {
    const output = await PDFDocument.load(outputBytes, { updateMetadata: false });
    const outputSizes = output.getPages().map((page) => sizeOf(page));
    const sizesMatch = outputSizes.length === inputSizes.length && outputSizes.every((size, index) => (
      Math.abs(size.width - inputSizes[index].width) < 0.01
      && Math.abs(size.height - inputSizes[index].height) < 0.01
      && size.rotation === inputSizes[index].rotation
    ));
    return {
      ok: sizesMatch,
      inputPages: inputSizes.length,
      outputPages: outputSizes.length,
      sizesMatch,
      orderMatch: sizesMatch,
    };
  } catch (error) {
    return { ok: false, inputPages: inputSizes.length, outputPages: 0, sizesMatch: false, orderMatch: false, message: String(error?.message ?? error) };
  }
}

// ---------------------------------------------------------------- round trip (M1)

// Reads and rewrites every content stream without changing anything: pages,
// forms and Type 3 glyphs go through the tokenizer, the interpreter and the
// serializer. The output must render exactly like the input; the browser
// tests check that pixel by pixel. Returns the new PDF's bytes.
export async function roundTrip(inputBytes) {
  const document = await loadDocument(inputBytes);
  const context = document.context;
  const caches = createCaches();
  const seenForms = new Set();
  const seenGlyphs = new Set();
  for (const page of document.getPages()) {
    const resources = pageResources(context, page.node);
    const ops = tokenize(pageContentBytes(context, page.node));
    const analysis = analyseContent({ context, ops, resources, matrix: IDENTITY, clipBox: null, caches, seenForms });
    setPageContentBytes(context, page.node, serialize(ops));
    for (const form of analysis.forms) replaceStreamData(context, form.ref, form.stream, serialize(form.ops));
    for (const font of analysis.type3Fonts) {
      const charProcs = font.type3?.charProcs;
      if (!(charProcs instanceof PDFDict) || seenGlyphs.has(charProcs)) continue;
      seenGlyphs.add(charProcs);
      for (const [, ref] of charProcs.entries()) {
        const stream = resolve(context, ref);
        if (stream instanceof PDFStream) replaceStreamData(context, ref, stream, serialize(tokenize(streamData(stream))));
      }
    }
  }
  return document.save({ updateFieldAppearances: false });
}
