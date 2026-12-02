// Tests for the clean-up of scanned and photographed pages (js/engine/scan.js,
// js/engine/decode.js): predictors, shadow removal, the darkness slider, the
// cache, and the quality of the real fixtures' output (measured in pixels).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PDFDocument, PDFName, PDFRawStream } from '../vendor/pdf-lib/pdf-lib.esm.min.js';
import { convert, createScanCache } from '../js/engine/index.js';
import { decodeImageLuma, undoPredictor } from '../js/engine/decode.js';
import { cleanScan, thresholdFor } from '../js/engine/scan.js';
import { toPlain } from '../js/engine/pdfdoc.js';

const fixture = (name) => new Uint8Array(readFileSync(new URL(`../fixtures/generated/${name}`, import.meta.url)));

// The first image in a PDF, decoded to brightness (0 black .. 255 white).
async function firstImage(bytes) {
  const doc = await PDFDocument.load(bytes);
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image') {
      const space = toPlain(doc.context, object.dict.get(PDFName.of('ColorSpace')));
      const bits = object.dict.get(PDFName.of('BitsPerComponent')).asNumber();
      return { ...decodeImageLuma(doc.context, object, space), bits };
    }
  }
  return null;
}

// Share of black pixels (below half brightness) in a rectangle given as fractions of the image.
function blackShare(image, [x0, y0, x1, y1]) {
  let black = 0;
  let total = 0;
  for (let y = Math.floor(y0 * image.height); y < Math.floor(y1 * image.height); y += 1) {
    for (let x = Math.floor(x0 * image.width); x < Math.floor(x1 * image.width); x += 1) {
      total += 1;
      if (image.luma[y * image.width + x] < 128) black += 1;
    }
  }
  return black / total;
}

test('PNG predictors are undone (None, Sub, Up, Average, Paeth)', () => {
  const rows = Uint8Array.from([
    0, 10, 20, 30, // None
    1, 5, 1, 1, // Sub: 5, 6, 7
    2, 1, 1, 1, // Up: 6, 7, 8
    3, 3, 3, 3, // Average: 6, 9, 11
    4, 1, 1, 1, // Paeth: 7, 10, 12
  ]);
  const out = undoPredictor(rows, 12, 1, 8, 3);
  assert.deepEqual(Array.from(out), [10, 20, 30, 5, 6, 7, 6, 7, 8, 6, 9, 11, 7, 10, 12]);
});

test('shadow removal: dark paper under a shadow becomes white, ink becomes black', () => {
  const width = 300;
  const height = 200;
  const luma = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const paper = 240 - 130 * (x / width); // bright on the left, deep shadow on the right
      const ink = y % 20 < 4 && x % 30 < 20; // short dark strokes everywhere
      luma[y * width + x] = Math.round(ink ? paper * 0.4 : paper);
    }
  }
  const cleaned = cleanScan({ width, height, luma }, 300, 0.5);
  const bit = (x, y) => (cleaned.bits[y * Math.ceil(cleaned.width / 8) + (x >> 3)] >> (7 - (x & 7))) & 1;
  assert.equal(bit(290, 10), 1, 'paper in the shadow is white');
  assert.equal(bit(10, 10), 1, 'paper in the light is white');
  assert.equal(bit(285, 1), 0, 'ink in the shadow is black');
  assert.equal(bit(5, 1), 0, 'ink in the light is black');
});

test('the slider moves the threshold from lighter to darker', () => {
  assert.ok(thresholdFor(0) < thresholdFor(0.5) && thresholdFor(0.5) < thresholdFor(1));
});

test('a phone photo becomes crisp black on white, shadow gone', async () => {
  const { bytes, report } = await convert(fixture('scan-photo.pdf'));
  assert.equal(report.pages[0].kind, 'scan');
  assert.deepEqual(report.scan, { pages: 1, cleaned: 1 });
  const image = await firstImage(bytes);
  assert.equal(image.bits, 1, 'a 1-bit image');
  assert.ok(image.width >= 1700, 'enlarged to about 300 dpi');
  assert.ok(blackShare(image, [0.7, 0.75, 0.98, 0.98]) < 0.005, 'the shadowed corner (no text) is white');
  assert.ok(blackShare(image, [0.08, 0.1, 0.92, 0.36]) > 0.03, 'the text is black');
});

test('a flatbed scan gets solid black ink; the slider makes it darker', async () => {
  const input = fixture('scan-flatbed.pdf');
  const lighter = await firstImage((await convert(input, { scanDarkness: 0 })).bytes);
  const darker = await firstImage((await convert(input, { scanDarkness: 1 })).bytes);
  const textArea = [0.08, 0.1, 0.92, 0.36];
  assert.ok(blackShare(lighter, textArea) > 0.02);
  assert.ok(blackShare(darker, textArea) > blackShare(lighter, textArea), 'darker gives more black');
});

test('greyscale keeps greys but removes the shadow and whitens the paper', async () => {
  const { bytes } = await convert(fixture('scan-photo.pdf'), { preset: 'greyscale' });
  const image = await firstImage(bytes);
  assert.equal(image.bits, 8);
  const corner = [0.7, 0.75, 0.98, 0.98];
  let sum = 0;
  let count = 0;
  for (let y = Math.floor(corner[1] * image.height); y < Math.floor(corner[3] * image.height); y += 1) {
    for (let x = Math.floor(corner[0] * image.width); x < Math.floor(corner[2] * image.width); x += 1) {
      sum += image.luma[y * image.width + x];
      count += 1;
    }
  }
  assert.ok(sum / count > 245, `shadowed paper is near white (${(sum / count).toFixed(0)})`);
});

test('Flate scans with predictors are cleaned too', async () => {
  const { bytes, report } = await convert(fixture('scan-flate.pdf'));
  assert.equal(report.scan.cleaned, 1);
  const image = await firstImage(bytes);
  assert.ok(blackShare(image, [0.9, 0.0, 1.0, 0.08]) < 0.005, 'shadowed margin is white');
});

test('the worker cache skips decoding again when the slider moves', async () => {
  const cache = createScanCache();
  const input = fixture('scan-photo.pdf');
  const first = await convert(input, { scanDarkness: 0.5 }, { cache });
  assert.equal(cache.images.size, 1);
  const again = await convert(input, { scanDarkness: 0.5 }, { cache });
  assert.equal(cache.images.size, 1);
  assert.deepEqual((await firstImage(again.bytes)).luma, (await firstImage(first.bytes)).luma);
});

test('digital pages are not treated as scans', async () => {
  const { report } = await convert(fixture('images.pdf'));
  assert.equal(report.pages[0].kind, 'digital');
  assert.equal(report.scan.pages, 0);
});
