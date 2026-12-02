// js/engine/decode.js
//
// Reads the pixels of an image inside a PDF and returns its brightness
// ("luma") as one byte per pixel: 0 is black, 255 is white. The scan clean-up
// (scan.js) works on that. It handles the formats scans and phone photos
// use: JPEG (DCTDecode, decoded by pdf.js's own JavaScript decoder, so it
// runs in the worker and in Node alike) and Flate (zlib, like PNG), including
// PNG "predictors". Anything else (JPEG 2000, JBIG2, CCITT) returns null:
// JBIG2 and CCITT scans are already black and white.

import { JpegImage } from '../../vendor/pdfjs/pdf.image_decoders.min.mjs';
import { makeColourSpace } from './colour.js';
import { PDFArray, PDFName, decodePDFRawStream, get, getNumber, resolve } from './pdfdoc.js';

const luma = (red, green, blue) => 0.299 * red + 0.587 * green + 0.114 * blue;

// Returns { width, height, luma: Uint8Array } or null when the image can't be read.
// `plainSpace` is the image's original colour space as a plain value (pdfdoc.toPlain).
export function decodeImageLuma(context, stream, plainSpace) {
  const filters = filterNames(context, stream);
  const width = getNumber(context, stream, 'Width', 0);
  const height = getNumber(context, stream, 'Height', 0);
  if (!width || !height || filters.length > 1) return null;
  const space = makeColourSpace(plainSpace);
  const decode = numbersOf(get(context, stream, 'Decode'));
  try {
    if (filters[0] === 'DCTDecode') return decodeJpeg(context, stream, width, height, space, decode);
    if (filters.length === 0 || filters[0] === 'FlateDecode') return decodeFlate(context, stream, width, height, space, decode);
  } catch {
    return null; // damaged or unusual data: the caller leaves the image as it is
  }
  return null;
}

function filterNames(context, stream) {
  const filter = get(context, stream, 'Filter');
  if (!filter) return [];
  const list = filter instanceof PDFArray ? filter.asArray().map((item) => resolve(context, item)) : [filter];
  return list.map((item) => (item instanceof PDFName ? item.decodeText() : String(item)));
}

function numbersOf(value) {
  return value instanceof PDFArray ? value.asArray().map((item) => item?.asNumber?.() ?? 0) : null;
}

// ---------------------------------------------------------------- JPEG

function decodeJpeg(context, stream, width, height, space, decode) {
  const options = {};
  const params = get(context, stream, 'DecodeParms');
  const colourTransform = params ? getNumber(context, params, 'ColorTransform', undefined) : undefined;
  if (colourTransform !== undefined) options.colorTransform = colourTransform;
  // An inverted /Decode array (common for Adobe CMYK JPEGs) becomes pdf.js's decodeTransform.
  if (decode) {
    const transform = new Int32Array(decode.length);
    let needed = false;
    for (let index = 0; index < decode.length; index += 2) {
      transform[index] = ((decode[index + 1] - decode[index]) * 256) | 0;
      transform[index + 1] = (decode[index] * 255) | 0;
      if (transform[index] !== 256 || transform[index + 1] !== 0) needed = true;
    }
    if (needed) options.decodeTransform = transform;
  }
  const jpeg = new JpegImage(options);
  jpeg.parse(stream.contents);
  const data = jpeg.getData({ width, height, forceRGB: false, isSourcePDF: true });
  const components = jpeg.numComponents;
  return { width, height, luma: toLuma(data, width * height, components, space, 8, null) };
}

// ---------------------------------------------------------------- Flate

function decodeFlate(context, stream, width, height, space, decode) {
  const bits = getNumber(context, stream, 'BitsPerComponent', 8);
  const components = space.family === 'Indexed' ? 1 : space.components;
  if (![1, 2, 4, 8, 16].includes(bits) || components < 1) return null;
  let bytes = decodePDFRawStream(stream).decode();
  const params = get(context, stream, 'DecodeParms');
  const predictor = params ? getNumber(context, params, 'Predictor', 1) : 1;
  if (predictor >= 2) {
    const colors = getNumber(context, params, 'Colors', 1);
    const bitsPerComponent = getNumber(context, params, 'BitsPerComponent', 8);
    const columns = getNumber(context, params, 'Columns', 1);
    bytes = undoPredictor(bytes, predictor, colors, bitsPerComponent, columns);
  }
  const samples = unpackSamples(bytes, width, height, components, bits);
  return { width, height, luma: toLuma(samples, width * height, components, space, bits, decode) };
}

// Undoes PNG predictors (10-15: each row starts with a filter-type byte) and
// the TIFF predictor (2, horizontal differences, 8-bit samples).
export function undoPredictor(bytes, predictor, colors, bitsPerComponent, columns) {
  const pixelBytes = Math.max(1, Math.ceil((colors * bitsPerComponent) / 8));
  const rowBytes = Math.ceil((colors * bitsPerComponent * columns) / 8);
  if (predictor === 2) {
    const out = Uint8Array.from(bytes);
    if (bitsPerComponent !== 8) return out;
    for (let row = 0; row * rowBytes < out.length; row += 1) {
      for (let index = row * rowBytes + pixelBytes; index < Math.min(out.length, (row + 1) * rowBytes); index += 1) {
        out[index] = (out[index] + out[index - pixelBytes]) & 0xff;
      }
    }
    return out;
  }
  const rows = Math.floor(bytes.length / (rowBytes + 1));
  const out = new Uint8Array(rows * rowBytes);
  for (let row = 0; row < rows; row += 1) {
    const type = bytes[row * (rowBytes + 1)];
    const source = row * (rowBytes + 1) + 1;
    const target = row * rowBytes;
    for (let index = 0; index < rowBytes; index += 1) {
      const raw = bytes[source + index];
      const left = index >= pixelBytes ? out[target + index - pixelBytes] : 0;
      const up = row > 0 ? out[target - rowBytes + index] : 0;
      const upLeft = row > 0 && index >= pixelBytes ? out[target - rowBytes + index - pixelBytes] : 0;
      let value;
      if (type === 1) value = raw + left;
      else if (type === 2) value = raw + up;
      else if (type === 3) value = raw + ((left + up) >> 1);
      else if (type === 4) value = raw + paeth(left, up, upLeft);
      else value = raw;
      out[target + index] = value & 0xff;
    }
  }
  return out;
}

function paeth(left, up, upLeft) {
  const estimate = left + up - upLeft;
  const toLeft = Math.abs(estimate - left);
  const toUp = Math.abs(estimate - up);
  const toUpLeft = Math.abs(estimate - upLeft);
  if (toLeft <= toUp && toLeft <= toUpLeft) return left;
  return toUp <= toUpLeft ? up : upLeft;
}

// Spreads packed samples (1, 2, 4, 8 or 16 bits) into one number per sample.
function unpackSamples(bytes, width, height, components, bits) {
  if (bits === 8) return bytes;
  const perRow = width * components;
  const rowBytes = Math.ceil((perRow * bits) / 8);
  const out = new Uint16Array(perRow * height);
  for (let row = 0; row < height; row += 1) {
    for (let index = 0; index < perRow; index += 1) {
      if (bits === 16) {
        const offset = row * rowBytes + index * 2;
        out[row * perRow + index] = (bytes[offset] << 8) | bytes[offset + 1];
      } else {
        const bitOffset = index * bits;
        const byte = bytes[row * rowBytes + (bitOffset >> 3)] ?? 0;
        out[row * perRow + index] = (byte >> (8 - bits - (bitOffset & 7))) & ((1 << bits) - 1);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- brightness

// Turns samples into one brightness byte per pixel, through the colour space.
function toLuma(samples, pixels, components, space, bits, decode) {
  const maximum = 2 ** bits - 1;
  const out = new Uint8Array(pixels);
  const family = space.family;

  // Fast paths for the usual spaces; a lookup table for palettes and spot colours.
  if (family === 'Indexed' || (components === 1 && family !== 'DeviceGray')) {
    const table = new Uint8Array(maximum + 1);
    for (let value = 0; value <= maximum; value += 1) {
      const input = family === 'Indexed' ? value : decoded(value, maximum, decode, 0);
      table[value] = Math.round(luma(...space.toRgb([input])) * 255);
    }
    for (let pixel = 0; pixel < pixels; pixel += 1) out[pixel] = table[samples[pixel]];
    return out;
  }
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const offset = pixel * components;
    let value;
    if (components === 1) {
      value = decoded(samples[offset], maximum, decode, 0);
    } else if (components === 3 && family === 'DeviceRGB') {
      value = luma(decoded(samples[offset], maximum, decode, 0), decoded(samples[offset + 1], maximum, decode, 1), decoded(samples[offset + 2], maximum, decode, 2));
    } else {
      const values = [];
      for (let component = 0; component < components; component += 1) values.push(decoded(samples[offset + component], maximum, decode, component));
      value = luma(...space.toRgb(values));
    }
    out[pixel] = Math.max(0, Math.min(255, Math.round(value * 255)));
  }
  return out;
}

// A sample's value from 0 to 1, after the image's /Decode array (if any).
function decoded(sample, maximum, decode, component) {
  const fraction = sample / maximum;
  if (!decode) return fraction;
  const low = decode[2 * component] ?? 0;
  const high = decode[2 * component + 1] ?? 1;
  return low + fraction * (high - low);
}

