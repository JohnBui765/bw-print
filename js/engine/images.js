// js/engine/images.js
//
// Turns pictures grey without touching their pixels. An image's bytes stay
// exactly as they are (JPEG, PNG data, JPEG 2000...); only its colour space
// changes, to one that sends every colour through a small lookup table to a
// grey level: the colour's brightness with an S-shaped contrast curve.
// Technically the new colour space is a DeviceN (or Separation) space whose
// "tint transform" is a sampled function into DeviceGray. Size, placement and
// soft masks are unchanged, nothing is re-encoded, and nothing needs a canvas.
//
// Kept gradients in the Greyscale-only preset are turned grey the same way.

import { makeColourSpace } from './colour.js';
import { get, getDict, getName, PDFDict, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFStream, resolve, toPlain } from './pdfdoc.js';
import { isName } from './tokenizer.js';

const clamp01 = (value) => Math.min(1, Math.max(0, value));

// The contrast curve: 0 leaves greys alone, 1 is a full "smoothstep" S-curve.
export function contrastCurve(level, strength) {
  const x = clamp01(level);
  const s = x * x * (3 - 2 * x);
  return clamp01(x + clamp01(strength) * (s - x));
}

const luma = ([red, green, blue]) => 0.299 * red + 0.587 * green + 0.114 * blue;

// Tone curves: how a picture's brightness (0 black .. 1 white) is changed.
// Photos get the gentle S-curve; scanned pages get "levels": everything
// darker than `black` becomes black and everything lighter than `white`
// becomes white, so grey ink gets darker and off-white paper turns white.
export function photoTone(strength) {
  return { key: `photo${Math.round(strength * 100)}`, apply: (level) => contrastCurve(level, strength) };
}

export function levelsTone(darkness) {
  const amount = clamp01(darkness);
  const black = 0.15 + 0.25 * amount; // 0.15 (lighter) .. 0.40 (darker)
  const white = 0.92 - 0.12 * amount; // 0.92 (lighter) .. 0.80 (darker)
  return { key: `levels${Math.round(amount * 100)}`, apply: (level) => clamp01((level - black) / (white - black)) };
}

// Grid sizes for the lookup tables: fine enough that the curve looks smooth.
const GRID = { 1: 256, 3: 17, 4: 9 };

// Builds and remembers the shared grey colour spaces for one document.
export class GreySpaces {
  constructor(context, strength) {
    this.context = context;
    this.photo = photoTone(strength);
    this.cache = new Map();
  }

  // A colour space for `components` input numbers whose meaning is given by
  // `toRgb(values in 0..1)`, with the `tone` curve applied to the grey.
  // Returns a reference to an array object.
  forComponents(cacheKey, components, toRgb, tone = this.photo) {
    const key = cacheKey ? `${cacheKey}|${tone.key}` : null;
    if (key && this.cache.has(key)) return this.cache.get(key);
    const size = GRID[components] ?? 5;
    const samples = sampleGrid(components, size, (inputs) => tone.apply(luma(toRgb(inputs))));
    const functionStream = this.context.flateStream(samples, {
      FunctionType: 0,
      Domain: new Array(components).fill([0, 1]).flat(),
      Range: [0, 1],
      Size: new Array(components).fill(size),
      BitsPerSample: 8,
    });
    const functionRef = this.context.register(functionStream);
    const space = components === 1
      ? this.context.obj([PDFName.of('Separation'), PDFName.of('BWPrintGrey'), PDFName.of('DeviceGray'), functionRef])
      : this.context.obj([
        PDFName.of('DeviceN'),
        this.context.obj(Array.from({ length: components }, (_, index) => PDFName.of(`BWPrintInput${index + 1}`))),
        PDFName.of('DeviceGray'),
        functionRef,
      ]);
    const ref = this.context.register(space);
    if (key) this.cache.set(key, ref);
    return ref;
  }

  // The grey replacement for a colour space given as a plain value, or null
  // when it can't be replaced safely. Indexed spaces get a grey palette.
  forSpace(plainSpace, lookupNamed, tone = this.photo) {
    const space = makeColourSpace(plainSpace, lookupNamed);
    switch (space.family) {
      case 'DeviceGray':
        if (tone.key === 'photo0') return null; // plain grey and no curve: nothing to change
        return this.forComponents('gray', 1, ([grey]) => [grey, grey, grey], tone);
      case 'DeviceRGB':
        return this.forComponents('rgb', 3, (values) => values, tone);
      case 'DeviceCMYK':
        return this.forComponents('cmyk', 4, (values) => space.toRgb(values), tone);
      case 'Indexed':
        return this.greyIndexed(space, tone);
      case 'Separation':
        return space.invisible ? null : this.forComponents(null, 1, (values) => space.toRgb(values), tone);
      case 'DeviceN':
        if (space.invisible || space.components > 4) return null;
        return this.forComponents(null, space.components, (values) => space.toRgb(values), tone);
      default:
        return null; // Lab and anything unusual: left as it is, the report says so
    }
  }

  greyIndexed(space, tone = this.photo) {
    const count = space.highest + 1;
    const greys = new Uint8Array(count);
    for (let index = 0; index < count; index += 1) {
      greys[index] = Math.round(tone.apply(luma(space.toRgb([index]))) * 255);
    }
    const hex = Array.from(greys, (value) => value.toString(16).padStart(2, '0')).join('');
    return this.context.obj([PDFName.of('Indexed'), PDFName.of('DeviceGray'), space.highest, PDFHexString.of(hex)]);
  }
}

// Samples f over a grid of `size` points per input, first input fastest, as bytes.
function sampleGrid(components, size, f) {
  const total = size ** components;
  const bytes = new Uint8Array(total);
  const inputs = new Array(components).fill(0);
  for (let index = 0; index < total; index += 1) {
    let rest = index;
    for (let dimension = 0; dimension < components; dimension += 1) {
      inputs[dimension] = (rest % size) / (size - 1);
      rest = Math.floor(rest / size);
    }
    bytes[index] = Math.round(clamp01(f(inputs)) * 255);
  }
  return bytes;
}

// ---------------------------------------------------------------- image XObjects

// Images that are masks for other images must keep their values.
function collectMaskImages(context, objects) {
  const masks = new Set();
  const add = (value) => {
    if (value instanceof PDFRef) masks.add(value.toString());
  };
  for (const [, object] of objects) {
    const dictionary = object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : null;
    if (!dictionary) continue;
    add(dictionary.get(PDFName.of('SMask')));
    add(dictionary.get(PDFName.of('Mask')));
    // Soft masks of graphics states draw a group whose images are masks too.
    const softMask = resolve(context, dictionary.get(PDFName.of('SMask')));
    if (softMask instanceof PDFDict) {
      const group = resolve(context, softMask.get(PDFName.of('G')));
      const xobjects = group instanceof PDFStream ? getDict(context, getDict(context, group, 'Resources'), 'XObject') : null;
      for (const [, ref] of xobjects?.entries() ?? []) add(ref);
    }
  }
  return masks;
}

// Converts every image XObject in the document. Returns counts and warnings.
export function convertImages(context, greySpaces) {
  const objects = context.enumerateIndirectObjects();
  const masks = collectMaskImages(context, objects);
  const result = { converted: 0, colour: 0, unchanged: 0, skipped: [], originalSpaces: new Map() };
  const converted = new Set();

  for (const [ref, object] of objects) {
    if (!(object instanceof PDFRawStream)) continue;
    if (getName(context, object, 'Subtype') !== 'Image') continue;
    if (masks.has(ref.toString())) continue;
    if (get(context, object, 'ImageMask')?.asBoolean?.() === true) continue;
    const rawSpace = object.dict.get(PDFName.of('ColorSpace'));
    if (!rawSpace) {
      result.skipped.push(ref.toString()); // JPEG 2000 with its colour space inside: left alone
      continue;
    }
    const plain = toPlain(context, rawSpace);
    result.originalSpaces.set(ref.toString(), plain);
    const family = familyOf(plain);
    if (family === 'Lab' || (family === 'Indexed' && hasLabBase(plain))) {
      result.skipped.push(ref.toString());
      continue;
    }
    const replacement = greySpaces.forSpace(plain);
    if (!replacement) {
      result.unchanged += 1;
      continue;
    }
    if (family !== 'DeviceGray' && family !== 'CalGray') result.colour += 1;
    object.dict.set(PDFName.of('ColorSpace'), replacement);
    converted.add(ref.toString());
    result.converted += 1;
  }
  result.convertedRefs = converted;
  return result;
}

function familyOf(plain) {
  if (isName(plain)) return plain.value;
  if (Array.isArray(plain) && isName(plain[0])) {
    if (plain[0].value === 'ICCBased') {
      const count = plain[1]?.entries?.get('N');
      return count === 1 ? 'DeviceGray' : count === 4 ? 'DeviceCMYK' : 'DeviceRGB';
    }
    return plain[0].value;
  }
  return 'Unknown';
}

function hasLabBase(plain) {
  return Array.isArray(plain) && Array.isArray(plain[1]) && isName(plain[1][0], 'Lab');
}

// ---------------------------------------------------------------- gradients

// Greyscale-only preset: gradients keep their shape but turn grey. A shading
// can be its own object, or sit directly inside a pattern or a resources
// dictionary, so all three places are searched.
export function convertShadings(context, greySpaces) {
  const done = new Set();
  const convert = (value) => {
    const object = resolve(context, value);
    const dictionary = object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : null;
    if (!dictionary || done.has(dictionary) || !dictionary.has(PDFName.of('ShadingType'))) return;
    done.add(dictionary);
    const replacement = greySpaces.forSpace(toPlain(context, dictionary.get(PDFName.of('ColorSpace'))));
    if (replacement) dictionary.set(PDFName.of('ColorSpace'), replacement);
  };
  for (const [, object] of context.enumerateIndirectObjects()) {
    const dictionary = object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : null;
    if (!dictionary) continue;
    convert(object);
    convert(dictionary.get(PDFName.of('Shading'))); // a shading pattern
    const shadings = resolve(context, dictionary.get(PDFName.of('Shading')));
    if (shadings instanceof PDFDict && !shadings.has(PDFName.of('ShadingType'))) {
      for (const [, value] of shadings.entries()) convert(value); // a resources /Shading dictionary
    }
    const patterns = resolve(context, dictionary.get(PDFName.of('Pattern')));
    if (patterns instanceof PDFDict) {
      for (const [, value] of patterns.entries()) {
        const pattern = resolve(context, value);
        if (pattern instanceof PDFDict) convert(pattern.get(PDFName.of('Shading')));
      }
    }
  }
  return done.size;
}
