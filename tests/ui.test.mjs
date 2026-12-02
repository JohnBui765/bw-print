// tests/ui.test.mjs
//
// Unit tests for the interface's pure helpers: file names, sizes, status
// lines and the settings check. They need no browser.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorText, formatSize, outputName, statusText, uniqueNames, zipName } from '../js/ui/format.js';
import { sanitiseSettings } from '../js/ui/settings.js';
import { DEFAULT_SETTINGS } from '../js/engine/config.js';

test('outputName adds _BW before .pdf', () => {
  assert.equal(outputName('Lesson 3.pdf'), 'Lesson 3_BW.pdf');
  assert.equal(outputName('notes.PDF'), 'notes_BW.pdf');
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

test('statusText describes progress and results', () => {
  assert.equal(statusText({ status: 'converting', progress: { page: 2, pageCount: 5 } }), 'Converting page 3 of 5');
  assert.equal(statusText({ status: 'converting', progress: { page: 5, pageCount: 5 } }), 'Converting page 5 of 5');
  const report = {
    pageCount: 1,
    checks: { structure: { ok: true }, text: { ok: true }, audit: { ok: true } },
  };
  assert.equal(statusText({ status: 'done', report }), 'Done (1 page)');
  report.checks.audit.ok = false;
  assert.match(statusText({ status: 'done', report }), /some checks failed/);
});

test('errorText explains password-protected and unreadable files', () => {
  assert.match(errorText({ code: 'encrypted' }), /password-protected.*Save as PDF/);
  assert.match(errorText({ code: 'invalid-pdf' }), /isn’t a PDF/);
  assert.match(errorText({ code: 'internal', message: 'boom' }), /boom/);
});

test('sanitiseSettings keeps valid values and repairs the rest', () => {
  assert.deepEqual(sanitiseSettings(undefined), DEFAULT_SETTINGS);
  assert.deepEqual(sanitiseSettings('nonsense'), DEFAULT_SETTINGS);
  const settings = sanitiseSettings({ preset: 'greyscale', emphasis: 'shout', textDarkness: '0.8', minLineWidth: 0.1, imageContrast: 'x', fallbackDpi: 9000 });
  assert.equal(settings.preset, 'greyscale');
  assert.equal(settings.emphasis, DEFAULT_SETTINGS.emphasis);
  assert.equal(settings.textDarkness, 0.8);
  assert.equal(settings.minLineWidth, 0.5);
  assert.equal(settings.imageContrast, DEFAULT_SETTINGS.imageContrast);
  assert.equal(settings.fallbackDpi, 300);
});
