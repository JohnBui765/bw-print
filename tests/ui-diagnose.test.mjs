// Tests for js/ui/diagnose.js: naming the files missing on the web server
// when the converter cannot start. A fake fetch stands in for the server.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { explainStartFailure, filesFromManifest } from '../js/ui/diagnose.js';

const BASE = 'https://example.test/bw-print/';
const manifest = readFileSync(new URL('../precache-manifest.js', import.meta.url), 'utf8');

// A fake server that has every file except those whose path starts with `missingPrefix`.
function fakeServer(missingPrefix) {
  return async (url) => {
    const path = url.slice(BASE.length);
    if (path === 'precache-manifest.js') return { ok: true, text: async () => manifest };
    return { ok: !(missingPrefix && path.startsWith(missingPrefix)) };
  };
}

test('the file list is read from the precache manifest', () => {
  const files = filesFromManifest(manifest);
  assert.ok(files.includes('js/worker.js'));
  assert.ok(files.includes('vendor/pdf-lib/pdf-lib.esm.min.js'));
  assert.ok(!files.includes('./'));
});

test('a missing vendor folder is named, with an example and what to do', async () => {
  const message = await explainStartFailure(BASE, fakeServer('vendor/'));
  assert.match(message, /app files are missing on the web server, in vendor\//);
  assert.match(message, /for example vendor\//);
  assert.match(message, /Upload the whole app folder again/);
});

test('when every file is there, the message suggests a reload', async () => {
  const message = await explainStartFailure(BASE, fakeServer(null));
  assert.equal(message, 'The converter could not start. Reload the page and try again.');
});

test('offline, nothing is blamed', async () => {
  const offline = async () => { throw new TypeError('Failed to fetch'); };
  const message = await explainStartFailure(BASE, offline);
  assert.equal(message, 'The converter could not start. Reload the page and try again.');
});
