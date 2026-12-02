// Golden tests for the whole engine: every fixture (and any of Two's private
// lessons in fixtures/private/) is converted with both presets, then checked:
// same pages and sizes, identical words (pdf.js), and a clean audit.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { PDFDocument } from '../vendor/pdf-lib/pdf-lib.esm.min.js';
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { convert, EngineError, roundTrip } from '../js/engine/index.js';
import { compareText } from '../js/check/textcompare.js';

const vendor = new URL('../vendor/pdfjs/', import.meta.url);
pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', vendor).href;
const pdfjsParams = {
  cMapUrl: new URL('cmaps/', vendor).pathname,
  cMapPacked: true,
  standardFontDataUrl: new URL('standard_fonts/', vendor).pathname,
  wasmUrl: new URL('wasm/', vendor).pathname,
  verbosity: 0,
};

function pdfsIn(folder) {
  const url = new URL(folder, import.meta.url);
  if (!existsSync(url)) return [];
  return readdirSync(url).filter((file) => file.toLowerCase().endsWith('.pdf') && !/_BW\.pdf$/i.test(file))
    .map((file) => ({ file, url: new URL(file, url) }));
}

const generated = pdfsIn('../fixtures/generated/');
const privateLessons = pdfsIn('../fixtures/private/');

for (const { file, url } of [...generated, ...privateLessons]) {
  for (const preset of ['photocopy', 'greyscale']) {
    test(`${file} (${preset}): pages, text and audit`, async () => {
      const input = new Uint8Array(readFileSync(url));
      const { bytes, report } = await convert(input, { preset });
      assert.equal(report.checks.structure.ok, true, 'page count, sizes and order');
      assert.equal(report.pages.every((page) => page.converted), true, JSON.stringify(report.warnings));
      const text = await compareText(pdfjs, input, bytes, pdfjsParams);
      assert.equal(text.status, 'identical', JSON.stringify(text.pages.filter((page) => !page.ok)));
      if (preset === 'photocopy') {
        assert.deepEqual(report.checks.audit.issues, [], 'photocopy-safe output passes the audit');
      } else {
        // Greyscale only keeps dark areas on purpose; everything else must pass.
        const unexpected = report.checks.audit.issues.filter((issue) => issue.kind !== 'dark-area');
        assert.deepEqual(unexpected, []);
      }
    });
  }
}

test('the round trip keeps pages and text', async () => {
  for (const { url } of generated) {
    const input = new Uint8Array(readFileSync(url));
    const output = await roundTrip(input);
    const text = await compareText(pdfjs, input, output, pdfjsParams);
    assert.equal(text.ok, true);
  }
});

test('roles found on the realistic Chrome lesson', async () => {
  const input = new Uint8Array(readFileSync(new URL('../fixtures/generated/chrome-lesson.pdf', import.meta.url)));
  const { report } = await convert(input);
  const counts = report.pages[0].counts;
  assert.equal(counts.stripe, 4, 'two striped rows of two cells');
  assert.equal(counts.highlight, 1, 'the <mark> word');
  assert.equal(counts.chart, 6, 'three pie slices and three legend swatches');
  assert.equal(counts.image, 1);
  assert.equal(report.images.converted, 1);
  assert.ok(report.palette.length >= 8);
});

test('a page that is not a PDF is refused clearly', async () => {
  await assert.rejects(convert(new TextEncoder().encode('hello')), (error) => error instanceof EngineError && error.code === 'invalid-pdf');
});

test('a password-protected PDF is refused clearly', async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  const text = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1');
  const locked = text.replace('trailer\n<<', 'trailer\n<<\n/Encrypt << /Filter /Standard /V 1 /R 2 >>');
  await assert.rejects(convert(Buffer.from(locked, 'latin1')), (error) => error.code === 'encrypted');
});

test('cancelling stops between pages', async () => {
  const input = new Uint8Array(readFileSync(new URL('../fixtures/generated/lesson-basics.pdf', import.meta.url)));
  let pagesDone = 0;
  await assert.rejects(
    convert(input, {}, { onProgress: () => { pagesDone += 1; }, isCancelled: () => pagesDone >= 1 }),
    (error) => error.code === 'cancelled',
  );
  assert.equal(pagesDone, 1);
});
