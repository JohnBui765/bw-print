// js/engine/fonts.js
//
// To know where a piece of text sits on the page (for example, "is this text
// on top of that coloured box?"), the engine needs each font's glyph widths
// and its height above and below the baseline. This module reads them from
// the font dictionaries. It does not draw anything, so approximations are
// fine where a PDF leaves information out.
//
// Widths and heights are returned in "text space" for a 1-point font, so a
// width of 0.5 means half the font size.

import { get, getArray, getDict, getName, getNumber, getNumbers, PDFStream, streamData } from './pdfdoc.js';
import { bytesToLatin1 } from './tokenizer.js';

const DEFAULT_ASCENT = 0.8;
const DEFAULT_DESCENT = -0.2;

// Average glyph widths for the 14 standard fonts, which PDFs may use without
// listing widths.
function standardWidth(baseFont = '') {
  if (/Courier/i.test(baseFont)) return 0.6;
  if (/Times/i.test(baseFont)) return 0.45;
  return 0.52;
}

// Reads a font once and remembers it, keyed by its dictionary object.
export function loadFont(context, fontDict, cache) {
  if (cache?.has(fontDict)) return cache.get(fontDict);
  let font;
  try {
    const subtype = getName(context, fontDict, 'Subtype');
    font = subtype === 'Type0' ? compositeFont(context, fontDict) : simpleFont(context, fontDict, subtype);
  } catch {
    font = fallbackFont();
  }
  cache?.set(fontDict, font);
  return font;
}

function fallbackFont() {
  return {
    subtype: 'Unknown',
    isType3: false,
    ascent: DEFAULT_ASCENT,
    descent: DEFAULT_DESCENT,
    readCodes: singleByteCodes,
    widthOf: () => 0.5,
  };
}

function singleByteCodes(bytes) {
  return Array.from(bytes, (code) => ({ code, isSpace: code === 32 }));
}

function heightsFromDescriptor(context, fontDict, descriptorOwner, scale) {
  const descriptor = getDict(context, descriptorOwner, 'FontDescriptor');
  let ascent = descriptor ? getNumber(context, descriptor, 'Ascent', 0) * scale : 0;
  let descent = descriptor ? getNumber(context, descriptor, 'Descent', 0) * scale : 0;
  if (!ascent) {
    const box = getNumbers(context, descriptor ?? fontDict, 'FontBBox', null);
    if (box && box[3] > box[1]) {
      ascent = box[3] * scale;
      descent = Math.min(0, box[1] * scale);
    }
  }
  return {
    ascent: ascent > 0.2 && ascent < 2 ? ascent : DEFAULT_ASCENT,
    descent: descent < 0 && descent > -1 ? descent : DEFAULT_DESCENT,
  };
}

// Type 1, TrueType and Type 3 fonts: one byte per character.
function simpleFont(context, fontDict, subtype) {
  const isType3 = subtype === 'Type3';
  const fontMatrix = isType3 ? getNumbers(context, fontDict, 'FontMatrix', [0.001, 0, 0, 0.001, 0, 0]) : null;
  // Type 3 widths are in glyph space and the font matrix scales them; others are in 1/1000 em.
  const widthScale = isType3 ? fontMatrix[0] : 0.001;
  const heightScale = isType3 ? Math.abs(fontMatrix[3]) || 0.001 : 0.001;
  const firstChar = getNumber(context, fontDict, 'FirstChar', 0);
  const widths = getArray(context, fontDict, 'Widths')?.map((item) => item?.asNumber?.() ?? 0);
  const descriptor = getDict(context, fontDict, 'FontDescriptor');
  const missing = descriptor ? getNumber(context, descriptor, 'MissingWidth', 0) : 0;
  const fallback = widths ? missing * widthScale : standardWidth(getName(context, fontDict, 'BaseFont'));
  const heights = isType3
    ? type3Heights(context, fontDict, heightScale)
    : heightsFromDescriptor(context, fontDict, fontDict, 0.001);

  const font = {
    subtype,
    isType3,
    ...heights,
    readCodes: singleByteCodes,
    widthOf(code) {
      const width = widths?.[code - firstChar];
      return typeof width === 'number' ? width * widthScale : fallback;
    },
  };
  if (isType3) {
    font.type3 = {
      fontMatrix,
      charProcs: getDict(context, fontDict, 'CharProcs'),
      resources: getDict(context, fontDict, 'Resources'),
    };
  }
  return font;
}

function type3Heights(context, fontDict, scale) {
  const box = getNumbers(context, fontDict, 'FontBBox', null);
  if (box && box[3] > box[1]) {
    const ascent = box[3] * scale;
    const descent = Math.min(0, box[1] * scale);
    if (ascent > 0.2 && ascent < 2 && descent > -1) return { ascent, descent };
  }
  return { ascent: DEFAULT_ASCENT, descent: DEFAULT_DESCENT };
}

// Type 0 (composite) fonts: codes of one to four bytes, mapped to CIDs whose
// widths are listed in the descendant font's /W array.
function compositeFont(context, fontDict) {
  const descendant = getArray(context, fontDict, 'DescendantFonts')?.[0];
  const encodingName = getName(context, fontDict, 'Encoding');
  const encodingStream = get(context, fontDict, 'Encoding');
  const cmap = encodingStream instanceof PDFStream ? parseCMap(bytesToLatin1(streamData(encodingStream))) : null;
  const vertical = /-V$/.test(encodingName ?? '') || cmap?.vertical === true;

  const defaultWidth = descendant ? getNumber(context, descendant, 'DW', 1000) : 1000;
  const widths = descendant ? parseWidths(getArray(context, descendant, 'W') ?? []) : new Map();
  const heights = descendant
    ? heightsFromDescriptor(context, descendant, descendant, 0.001)
    : { ascent: DEFAULT_ASCENT, descent: DEFAULT_DESCENT };

  return {
    subtype: 'Type0',
    isType3: false,
    vertical,
    ...heights,
    readCodes: cmap ? (bytes) => readWithCMap(bytes, cmap) : twoByteCodes,
    widthOf(code) {
      const cid = cmap ? cmap.toCid(code) : code;
      return (widths.get(cid) ?? defaultWidth) * 0.001;
    },
  };
}

function twoByteCodes(bytes) {
  const codes = [];
  for (let index = 0; index + 1 < bytes.length; index += 2) {
    codes.push({ code: bytes[index] * 256 + bytes[index + 1], isSpace: false });
  }
  return codes;
}

// The /W array: [first [w1 w2 ...]] or [first last w].
function parseWidths(items) {
  const widths = new Map();
  const numbers = (item) => resolveNumber(item);
  let index = 0;
  while (index < items.length) {
    const first = numbers(items[index]);
    const next = items[index + 1];
    const list = next?.asArray?.();
    if (list) {
      list.forEach((item, offset) => widths.set(first + offset, numbers(item)));
      index += 2;
    } else {
      const last = numbers(next);
      const width = numbers(items[index + 2]);
      for (let cid = first; cid <= last && cid - first < 65536; cid += 1) widths.set(cid, width);
      index += 3;
    }
  }
  return widths;
}

function resolveNumber(item) {
  return item?.asNumber?.() ?? 0;
}

// A small reader for embedded CMaps: the code ranges (how many bytes each
// code has) and the code-to-CID mappings.
export function parseCMap(text) {
  const ranges = [];
  const mappings = [];
  const hex = (value) => Number.parseInt(value, 16);
  for (const block of text.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) {
    for (const [, low, high] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      ranges.push({ length: low.length / 2, low: hex(low), high: hex(high) });
    }
  }
  for (const block of text.matchAll(/begincidrange([\s\S]*?)endcidrange/g)) {
    for (const [, low, high, cid] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(\d+)/g)) {
      mappings.push({ low: hex(low), high: hex(high), cid: Number(cid) });
    }
  }
  for (const block of text.matchAll(/begincidchar([\s\S]*?)endcidchar/g)) {
    for (const [, code, cid] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*(\d+)/g)) {
      mappings.push({ low: hex(code), high: hex(code), cid: Number(cid) });
    }
  }
  if (ranges.length === 0) ranges.push({ length: 2, low: 0, high: 0xffff });
  return {
    ranges,
    vertical: /\/WMode\s+1/.test(text),
    toCid(code) {
      const mapping = mappings.find((item) => code >= item.low && code <= item.high);
      return mapping ? mapping.cid + (code - mapping.low) : code;
    },
  };
}

function readWithCMap(bytes, cmap) {
  const codes = [];
  let index = 0;
  while (index < bytes.length) {
    let matched = false;
    let code = 0;
    for (let length = 1; length <= 4 && index + length <= bytes.length; length += 1) {
      code = code * 256 + bytes[index + length - 1];
      if (cmap.ranges.some((range) => range.length === length && code >= range.low && code <= range.high)) {
        codes.push({ code, isSpace: length === 1 && code === 32 });
        index += length;
        matched = true;
        break;
      }
    }
    if (!matched) {
      codes.push({ code: bytes[index], isSpace: false });
      index += 1;
    }
  }
  return codes;
}
