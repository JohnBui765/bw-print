// tests/ui.test.mjs
//
// Unit tests for the interface's pure helpers: file names, sizes, status
// lines, notes and the settings check. They need no browser.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checksFailed, errorText, formatSize, outputName, scanNote, uniqueNames, variantStatusText, zipName } from '../js/ui/format.js';
import { sanitiseSettings } from '../js/ui/settings.js';
import { DEFAULT_SETTINGS } from '../js/engine/config.js';

const goodReport = (pageCount = 1) => ({
  pageCount,
  checks: { structure: { ok: true }, text: { ok: true }, audit: { ok: true } },
});

test('outputName adds _BW or _Greyscale before .pdf', () => {
  assert.equal(outputName('Lesson 3.pdf'), 'Lesson 3_BW.pdf');
  assert.equal(outputName('Lesson 3.pdf', 'bw'), 'Lesson 3_BW.pdf');
  assert.equal(outputName('notes.PDF', 'greyscale'), 'notes_Greyscale.pdf');
  assert.equal(outputName('no extension'), 'no extension_BW.pdf');
  assert.equal(outputName('.pdf'), 'document_BW.pdf');
});

test('formatSize uses bytes, KB and MB', () => {
  assert.equal(formatSize(512), '512 bytes');
  assert.equal(formatSize(2048), '2 KB');
  assert.equal(formatSize(1.25 * 1024 * 1024), '1.3 MB');
});

test('zipName uses the local date and time', () => {
  assert.equal(zipName(new Date(2026, 11, 2, 9, 5)), 'bw-print-20261202-0905.zip');
});

test('uniqueNames numbers repeated names', () => {
  assert.deepEqual(uniqueNames(['a_BW.pdf', 'b_BW.pdf', 'a_BW.pdf', 'a_BW.pdf']),
    ['a_BW.pdf', 'b_BW.pdf', 'a_BW (2).pdf', 'a_BW (3).pdf']);
});

test('variantStatusText describes progress, updates and results', () => {
  const converting = { status: 'converting', progress: { page: 2, pageCount: 5 }, bytes: null };
  assert.equal(variantStatusText(converting, 'bw', false), 'Making B&W: page 3 of 5');
  assert.equal(variantStatusText({ ...converting, progress: { page: 5, pageCount: 5 } }, 'bw', false), 'Making B&W: page 5 of 5');
  assert.equal(variantStatusText({ ...converting, bytes: new Uint8Array(1) }, 'greyscale', false), 'Updating Greyscale: page 3 of 5');
  assert.equal(variantStatusText({ status: 'waiting', bytes: null }, 'bw', false), 'B&W: waiting');

  const done = { status: 'done', report: goodReport(2) };
  assert.equal(variantStatusText(done, 'bw', true), 'B&W: done (2 pages)');
  assert.equal(variantStatusText(done, 'bw', false), 'B&W: out of date');
  const failed = { status: 'done', report: { ...goodReport(), checks: { ...goodReport().checks, audit: { ok: false } } } };
  assert.match(variantStatusText(failed, 'greyscale', true), /some checks failed/);
  assert.match(variantStatusText({ status: 'error', error: { code: 'invalid-pdf' } }, 'bw', false), /isn’t a PDF/);
});

test('checksFailed looks at structure, text and audit', () => {
  assert.equal(checksFailed(null), false);
  assert.equal(checksFailed(goodReport()), false);
  const textFailed = goodReport();
  textFailed.checks.text = { ok: false };
  assert.equal(checksFailed(textFailed), true);
  const pending = goodReport();
  pending.checks.text = { ok: null };
  assert.equal(checksFailed(pending), false);
});

test('scanNote mentions scanned pages only when there are some', () => {
  assert.equal(scanNote(goodReport(), 'bw'), null);
  assert.equal(scanNote({ scan: { pages: 12, cleaned: 12 } }, 'bw'), '12 scanned pages made crisp black and white');
  assert.equal(scanNote({ scan: { pages: 1, cleaned: 1 } }, 'bw'), '1 scanned page made crisp black and white');
  assert.equal(scanNote({ scan: { pages: 3, cleaned: 3 } }, 'greyscale'), '3 scanned pages in greyscale');
});

test('errorText explains password-protected and unreadable files', () => {
  assert.match(errorText({ code: 'encrypted' }), /password-protected.*Save as PDF/);
  assert.match(errorText({ code: 'invalid-pdf' }), /isn’t a PDF/);
  assert.match(errorText({ code: 'internal', message: 'boom' }), /boom/);
  assert.equal(errorText({ code: 'cannot-start', message: 'Upload vendor/.' }), 'Upload vendor/.');
});

test('sanitiseSettings keeps valid values and repairs the rest', () => {
  assert.deepEqual(sanitiseSettings(undefined), DEFAULT_SETTINGS);
  assert.deepEqual(sanitiseSettings('nonsense'), DEFAULT_SETTINGS);
  const settings = sanitiseSettings({ preset: 'greyscale', emphasis: 'shout', textDarkness: '0.8', minLineWidth: 0.1, imageContrast: 'x', fallbackDpi: 9000, scanDarkness: 1.7 });
  assert.equal(settings.preset, 'greyscale');
  assert.equal(settings.emphasis, DEFAULT_SETTINGS.emphasis);
  assert.equal(settings.textDarkness, 0.8);
  assert.equal(settings.minLineWidth, 0.5);
  assert.equal(settings.imageContrast, DEFAULT_SETTINGS.imageContrast);
  assert.equal(settings.fallbackDpi, 300);
  assert.equal(settings.scanDarkness, 1);
  assert.equal(sanitiseSettings({ scanDarkness: '0.25' }).scanDarkness, 0.25);
});

