// js/engine/colour.js
//
// Colours in a PDF can be given in many "colour spaces": grey, RGB, CMYK,
// spot colours (Separation, DeviceN), palettes (Indexed), Lab, ICC profiles
// and patterns. The engine needs one common language to make decisions, so
// this module converts any of them to sRGB red, green and blue values from 0
// to 1. It also answers the questions the rules ask: is this colour grey?
// How dark is it? What does it look like at 40% opacity on white paper?

import { makeFunction } from './functions.js';
import { isName } from './tokenizer.js';
import { PDFStream, streamData, toPlain } from './pdfdoc.js';
import { COLOUR } from './config.js';

const clamp01 = (value) => Math.min(1, Math.max(0, value));

// ---------------------------------------------------------------- questions about colours

// Brightness as a greyscale printer sees it (Rec. 601 luma): 0 black, 1 white.
export function luminance([red, green, blue]) {
  return 0.299 * red + 0.587 * green + 0.114 * blue;
}

// How colourful a colour is: 0 for greys.
export function chroma([red, green, blue]) {
  return Math.max(red, green, blue) - Math.min(red, green, blue);
}

export function isGrey(rgb) {
  return chroma(rgb) <= COLOUR.greyChroma;
}

// 0 for white, 1 for black.
export function darkness(rgb) {
  return 1 - luminance(rgb);
}

export function isWhite(rgb) {
  return isGrey(rgb) && luminance(rgb) >= COLOUR.whiteLevel;
}

// The colour you see when `rgb` is painted at `alpha` opacity on white paper.
export function onWhite(rgb, alpha) {
  const a = clamp01(alpha);
  return rgb.map((channel) => a * channel + (1 - a));
}

export function toHex(rgb) {
  return `#${rgb.map((channel) => Math.round(clamp01(channel) * 255).toString(16).padStart(2, '0')).join('')}`;
}

// ---------------------------------------------------------------- colour spaces

// Every colour space object has: family, components (how many numbers a
// colour has), initial (the colour after "cs"), and toRgb(values).
const DEVICE_GRAY = Object.freeze({
  family: 'DeviceGray',
  components: 1,
  initial: [0],
  toRgb: ([grey = 0]) => [clamp01(grey), clamp01(grey), clamp01(grey)],
});

const DEVICE_RGB = Object.freeze({
  family: 'DeviceRGB',
  components: 3,
  initial: [0, 0, 0],
  toRgb: ([red = 0, green = 0, blue = 0]) => [clamp01(red), clamp01(green), clamp01(blue)],
});

// A simple CMYK conversion. Real printers use profiles; for deciding roles
// and greys this is close enough.
const DEVICE_CMYK = Object.freeze({
  family: 'DeviceCMYK',
  components: 4,
  initial: [0, 0, 0, 1],
  toRgb: ([cyan = 0, magenta = 0, yellow = 0, black = 0]) => [
    clamp01((1 - cyan) * (1 - black)),
    clamp01((1 - magenta) * (1 - black)),
    clamp01((1 - yellow) * (1 - black)),
  ],
});

const PATTERN = Object.freeze({ family: 'Pattern', components: 0, initial: [], toRgb: () => [0, 0, 0], base: null });

export const DeviceGray = DEVICE_GRAY;
export const DeviceRGB = DEVICE_RGB;
export const DeviceCMYK = DEVICE_CMYK;

const DEVICE_NAMES = {
  DeviceGray: DEVICE_GRAY, G: DEVICE_GRAY, CalGray: DEVICE_GRAY,
  DeviceRGB: DEVICE_RGB, RGB: DEVICE_RGB, CalRGB: DEVICE_RGB,
  DeviceCMYK: DEVICE_CMYK, CMYK: DEVICE_CMYK,
  Pattern: PATTERN,
};

// Builds a colour space from a plain value (a name or an array).
// `lookupNamed(name)` finds a named colour space in the resources.
export function makeColourSpace(value, lookupNamed = () => undefined, depth = 0) {
  if (depth > 8) return DEVICE_RGB;
  if (isName(value)) {
    if (DEVICE_NAMES[value.value]) return DEVICE_NAMES[value.value];
    const named = lookupNamed(value.value);
    return named === undefined ? DEVICE_RGB : makeColourSpace(named, lookupNamed, depth + 1);
  }
  if (!Array.isArray(value) || !isName(value[0])) return DEVICE_RGB;
  const family = value[0].value;
  switch (family) {
    case 'CalGray':
      return DEVICE_GRAY;
    case 'CalRGB':
      return DEVICE_RGB;
    case 'ICCBased':
      return iccBased(value[1], lookupNamed, depth);
    case 'Indexed':
    case 'I':
      return indexed(value, lookupNamed, depth);
    case 'Separation':
      return separation(value, lookupNamed, depth);
    case 'DeviceN':
      return deviceN(value, lookupNamed, depth);
    case 'Lab':
      return lab(value[1]);
    case 'Pattern':
      return value.length > 1
        ? { ...PATTERN, base: makeColourSpace(value[1], lookupNamed, depth + 1), components: 0 }
        : PATTERN;
    default:
      return DEVICE_NAMES[family] ?? DEVICE_RGB;
  }
}

function iccBased(stream, lookupNamed, depth) {
  const alternate = stream?.entries?.get('Alternate');
  if (alternate) {
    const space = makeColourSpace(alternate, lookupNamed, depth + 1);
    if (space.family !== 'Pattern') return space;
  }
  const count = stream?.entries?.get('N');
  if (count === 1) return DEVICE_GRAY;
  if (count === 4) return DEVICE_CMYK;
  return DEVICE_RGB;
}

function indexed(value, lookupNamed, depth) {
  const base = makeColourSpace(value[1], lookupNamed, depth + 1);
  const highest = Math.max(0, Math.round(value[2] ?? 0));
  const table = value[3]?.type === 'stream' ? streamData(value[3].stream) : value[3]?.bytes ?? new Uint8Array();
  const scale = base.family === 'Lab' ? base.byteToValue : (byte) => byte / 255;
  return {
    family: 'Indexed',
    components: 1,
    initial: [0],
    base,
    highest,
    table,
    toRgb([index = 0]) {
      const slot = Math.min(highest, Math.max(0, Math.round(index)));
      const values = [];
      for (let component = 0; component < base.components; component += 1) {
        values.push(scale(table[slot * base.components + component] ?? 0, component));
      }
      return base.toRgb(values);
    },
  };
}

function separation(value, lookupNamed, depth) {
  const colourant = isName(value[1]) ? value[1].value : '';
  const alternate = makeColourSpace(value[2], lookupNamed, depth + 1);
  const tint = safeFunction(value[3], alternate.components);
  return {
    family: 'Separation',
    components: 1,
    initial: [1],
    colourant,
    alternate,
    invisible: colourant === 'None',
    toRgb([amount = 1]) {
      // "All" means every printing plate, which prints as black.
      if (colourant === 'All') return [1 - clamp01(amount), 1 - clamp01(amount), 1 - clamp01(amount)];
      return alternate.toRgb(tint([amount]));
    },
  };
}

function deviceN(value, lookupNamed, depth) {
  const names = Array.isArray(value[1]) ? value[1].map((item) => item?.value ?? '') : [];
  const alternate = makeColourSpace(value[2], lookupNamed, depth + 1);
  const tint = safeFunction(value[3], alternate.components);
  return {
    family: 'DeviceN',
    components: names.length,
    initial: names.map(() => 1),
    colourants: names,
    alternate,
    invisible: names.length > 0 && names.every((item) => item === 'None'),
    toRgb: (values) => alternate.toRgb(tint(values)),
  };
}

// A tint transform that never throws: a broken function counts as black.
function safeFunction(plain, outputs) {
  try {
    const run = makeFunction(plain);
    return (inputs) => {
      try {
        return run(inputs);
      } catch {
        return new Array(outputs).fill(outputs === 4 ? 1 : 0);
      }
    };
  } catch {
    return () => new Array(outputs).fill(outputs === 4 ? 1 : 0);
  }
}

// CIE Lab to sRGB, via XYZ.
function lab(parameters) {
  const white = parameters?.entries?.get('WhitePoint') ?? [0.9505, 1, 1.089];
  const range = parameters?.entries?.get('Range') ?? [-100, 100, -100, 100];
  const f = (t) => (t > 6 / 29 ? t ** 3 : 3 * (6 / 29) ** 2 * (t - 4 / 29));
  const gamma = (channel) => (channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055);
  return {
    family: 'Lab',
    components: 3,
    initial: [0, Math.max(0, range[0]), Math.max(0, range[2])],
    byteToValue: (byte, component) => {
      if (component === 0) return (byte / 255) * 100;
      const low = range[(component - 1) * 2];
      const high = range[(component - 1) * 2 + 1];
      return low + (byte / 255) * (high - low);
    },
    toRgb([lightness = 0, a = 0, b = 0]) {
      const fy = (lightness + 16) / 116;
      const x = white[0] * f(fy + a / 500);
      const y = white[1] * f(fy);
      const z = white[2] * f(fy - b / 200);
      const red = 3.2406 * x - 1.5372 * y - 0.4986 * z;
      const green = -0.9689 * x + 1.8758 * y + 0.0415 * z;
      const blue = 0.0557 * x - 0.204 * y + 1.057 * z;
      return [clamp01(gamma(red)), clamp01(gamma(green)), clamp01(gamma(blue))];
    },
  };
}

// The colour in the middle of a gradient (a shading dictionary or stream),
// used to describe it and to know how dark it is. Null when unknown.
export function shadingRgb(context, shading) {
  try {
    const plain = toPlain(context, shading instanceof PDFStream ? shading.dict : shading);
    const entries = plain?.entries;
    if (!entries) return null;
    const space = makeColourSpace(entries.get('ColorSpace'));
    const fn = entries.get('Function');
    if (!fn) return null;
    const domain = Array.isArray(entries.get('Domain')) ? entries.get('Domain') : [0, 1];
    const middle = (domain[0] + domain[1]) / 2;
    const inputs = entries.get('ShadingType') === 1 ? [middle, (domain[2] + domain[3]) / 2 || 0.5] : [middle];
    return space.toRgb(makeFunction(fn)(inputs));
  } catch {
    return null;
  }
}
