// Tests for js/engine/colour.js and js/engine/functions.js.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeColourSpace, luminance, isGrey, onWhite, toHex, darkness } from '../js/engine/colour.js';
import { makeFunction } from '../js/engine/functions.js';
import { contrastCurve } from '../js/engine/images.js';
import { name, pdfString, dict } from '../js/engine/tokenizer.js';

const close = (actual, expected, epsilon = 1e-3) => {
  const values = Array.isArray(actual) ? actual : [actual];
  const wanted = Array.isArray(expected) ? expected : [expected];
  values.forEach((value, index) => assert.ok(Math.abs(value - wanted[index]) <= epsilon, `${values} vs ${wanted}`));
};

const fn = (entries, stream) => ({ type: stream ? 'stream' : 'dict', entries: new Map(Object.entries(entries)), stream });

test('device colour spaces convert to sRGB', () => {
  close(makeColourSpace(name('DeviceGray')).toRgb([0.25]), [0.25, 0.25, 0.25]);
  close(makeColourSpace(name('DeviceRGB')).toRgb([1, 0.5, 0]), [1, 0.5, 0]);
  close(makeColourSpace(name('DeviceCMYK')).toRgb([0, 1, 1, 0]), [1, 0, 0]);
  close(makeColourSpace(name('DeviceCMYK')).toRgb([0, 0, 0, 1]), [0, 0, 0]);
});

test('questions about colours', () => {
  assert.equal(isGrey([0.5, 0.5, 0.52]), true);
  assert.equal(isGrey([0.9, 0.1, 0.1]), false);
  close(luminance([1, 1, 1]), 1);
  close(darkness([0, 0, 0]), 1);
  close(onWhite([0, 0, 0], 0.25), [0.75, 0.75, 0.75]);
  assert.equal(toHex([1, 0.5, 0]), '#ff8000');
});

test('Indexed colours look up their palette', () => {
  const space = makeColourSpace([name('Indexed'), name('DeviceRGB'), 1, pdfString(Uint8Array.from([255, 0, 0, 0, 0, 255]))]);
  close(space.toRgb([0]), [1, 0, 0]);
  close(space.toRgb([1]), [0, 0, 1]);
});

test('Separation colours go through their tint transform', () => {
  const tint = fn({ FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 0.6, 0.9, 0], N: 1 });
  const space = makeColourSpace([name('Separation'), name('Spot'), name('DeviceCMYK'), tint]);
  close(space.toRgb([0]), [1, 1, 1]);
  close(space.toRgb([1]), [1, 0.4, 0.1]);
  assert.equal(makeColourSpace([name('Separation'), name('None'), name('DeviceGray'), tint]).invisible, true);
});

test('named colour spaces are looked up in the resources', () => {
  const space = makeColourSpace(name('CS0'), (key) => (key === 'CS0' ? name('DeviceCMYK') : undefined));
  assert.equal(space.family, 'DeviceCMYK');
});

test('Lab converts to sRGB', () => {
  const lab = makeColourSpace([name('Lab'), dict(new Map([['WhitePoint', [0.9505, 1, 1.089]]]))]);
  close(lab.toRgb([100, 0, 0]), [1, 1, 1], 0.02);
  close(lab.toRgb([0, 0, 0]), [0, 0, 0], 0.02);
});

test('functions: exponential, stitching, PostScript and sampled', () => {
  close(makeFunction(fn({ FunctionType: 2, Domain: [0, 1], C0: [0], C1: [1], N: 2 }))([0.5]), [0.25]);
  const stitched = makeFunction(fn({
    FunctionType: 3, Domain: [0, 1], Bounds: [0.5], Encode: [0, 1, 0, 1],
    Functions: [fn({ FunctionType: 2, Domain: [0, 1], C0: [0], C1: [1], N: 1 }), fn({ FunctionType: 2, Domain: [0, 1], C0: [1], C1: [0], N: 1 })],
  }));
  close(stitched([0.25]), [0.5]);
  close(stitched([0.75]), [0.5]);

  const postscript = fn({ FunctionType: 4, Domain: [0, 1, 0, 1], Range: [0, 1, 0, 1, 0, 1] }, null);
  postscript.stream = { getContents: () => new TextEncoder().encode('{ 2 copy add 2 div }') };
  // streamData() needs a pdf-lib stream; a plain object with getContents stands in.
  close(makeFunction(postscript)([0.2, 0.6]), [0.2, 0.6, 0.4]);

  const sampled = fn({ FunctionType: 0, Domain: [0, 1], Range: [0, 1], Size: [2], BitsPerSample: 8 }, null);
  sampled.stream = { getContents: () => Uint8Array.from([0, 255]) };
  close(makeFunction(sampled)([0.5]), [0.5], 0.01);
});

test('the contrast curve keeps black, white and the middle, and steepens the rest', () => {
  close(contrastCurve(0, 1), 0);
  close(contrastCurve(1, 1), 1);
  close(contrastCurve(0.5, 1), 0.5);
  assert.ok(contrastCurve(0.25, 1) < 0.25);
  assert.ok(contrastCurve(0.75, 1) > 0.75);
  close(contrastCurve(0.3, 0), 0.3);
});
