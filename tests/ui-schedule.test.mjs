// tests/ui-schedule.test.mjs
//
// Unit tests for js/ui/schedule.js: which conversion runs next, when old
// results count as out of date, and when "Save all" is ready.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newVariant, nextJob, saveAllState, settingsKey, variantFor } from '../js/ui/schedule.js';

const KEY = settingsKey({ preset: 'photocopy', scanDarkness: 0.5 });
const NEW_KEY = settingsKey({ preset: 'photocopy', scanDarkness: 0.8 });

function entry(id) {
  return { id, variants: { bw: newVariant(), greyscale: newVariant() } };
}

function finish(variant, key = KEY) {
  Object.assign(variant, { status: 'done', key, bytes: new Uint8Array(1), report: {} });
}

const job = (result) => (result ? `${result.entry.id}:${result.variant}` : null);

test('the settings key ignores the preset and the order of settings', () => {
  assert.equal(settingsKey({ preset: 'photocopy', a: 1, b: 2 }), settingsKey({ b: 2, a: 1, preset: 'greyscale' }));
  assert.notEqual(KEY, NEW_KEY);
});

test('variantFor maps filters to variants', () => {
  assert.equal(variantFor('bw'), 'bw');
  assert.equal(variantFor('greyscale'), 'greyscale');
  assert.equal(variantFor('original'), null);
});

test('the file on screen goes first, in the filter on screen, then its other filter', () => {
  const files = [entry(1), entry(2)];
  const context = { currentId: 2, filter: 'greyscale', key: KEY };
  assert.equal(job(nextJob(files, context)), '2:greyscale');
  finish(files[1].variants.greyscale);
  assert.equal(job(nextJob(files, context)), '2:bw');
});

test('other new files get all their B&W versions before any Greyscale', () => {
  const files = [entry(1), entry(2), entry(3)];
  const context = { currentId: 1, filter: 'bw', key: KEY };
  finish(files[0].variants.bw);
  finish(files[0].variants.greyscale);
  assert.equal(job(nextJob(files, context)), '2:bw');
  finish(files[1].variants.bw);
  assert.equal(job(nextJob(files, context)), '3:bw');
  finish(files[2].variants.bw);
  assert.equal(job(nextJob(files, context)), '2:greyscale');
});

test('Original shows the original but still prepares B&W first', () => {
  const files = [entry(1)];
  assert.equal(job(nextJob(files, { currentId: 1, filter: 'original', key: KEY })), '1:bw');
});

test('out-of-date results are redone for the file on screen only', () => {
  const files = [entry(1), entry(2)];
  for (const file of files) {
    finish(file.variants.bw);
    finish(file.variants.greyscale);
  }
  const context = { currentId: 1, filter: 'bw', key: NEW_KEY };
  assert.equal(job(nextJob(files, context)), '1:bw');
  finish(files[0].variants.bw, NEW_KEY);
  assert.equal(job(nextJob(files, context)), '1:greyscale');
  finish(files[0].variants.greyscale, NEW_KEY);
  assert.equal(nextJob(files, context), null, 'file 2 waits until it is viewed');
  // ...unless Save all needs it, and then only in the filter on screen.
  assert.equal(job(nextJob(files, { ...context, saveAllWanted: true })), '2:bw');
  finish(files[1].variants.bw, NEW_KEY);
  assert.equal(nextJob(files, { ...context, saveAllWanted: true }), null);
});

test('running, failed and cancelled conversions are not started again', () => {
  const files = [entry(1), entry(2), entry(3)];
  files[0].variants.bw.status = 'converting';
  Object.assign(files[1].variants.bw, { status: 'error', blockedKey: KEY });
  Object.assign(files[2].variants.bw, { status: 'cancelled', blockedKey: KEY });
  const context = { currentId: 1, filter: 'bw', key: KEY };
  assert.equal(job(nextJob(files, context)), '1:greyscale');
  // New settings give failed files another chance.
  assert.equal(job(nextJob(files, { ...context, key: NEW_KEY })), '1:greyscale');
  files[0].variants.greyscale.status = 'converting';
  assert.equal(job(nextJob(files, { ...context, key: NEW_KEY })), '2:bw');
});

test('Save all is ready when every usable file is up to date', () => {
  const files = [entry(1), entry(2), entry(3)];
  assert.deepEqual(saveAllState(files, 'original', KEY), { ready: false, waiting: 0, entries: [] });
  let state = saveAllState(files, 'bw', KEY);
  assert.equal(state.ready, false);
  assert.equal(state.waiting, 3);
  finish(files[0].variants.bw);
  finish(files[1].variants.bw);
  Object.assign(files[2].variants.bw, { status: 'error', blockedKey: KEY }); // left out of the zip
  state = saveAllState(files, 'bw', KEY);
  assert.equal(state.ready, true);
  assert.deepEqual(state.entries.map((file) => file.id), [1, 2]);
  assert.equal(saveAllState(files, 'bw', NEW_KEY).ready, false, 'out of date after a settings change');
});
