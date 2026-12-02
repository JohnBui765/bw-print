// tests/pwa.test.mjs
//
// Checks the rules that keep BW Print a well-behaved PWA on an origin it
// shares with Two's other apps (CLAUDE.md, ground rule 3): the manifest id,
// the bwprint- cache prefix, relative URLs, no network at runtime, and a
// precache list that matches the files on disk.
//
// The service worker tests run the real sw.js inside a Node "vm" sandbox
// with a fake Cache Storage, so they test what it does, not how it looks.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { ROOT, checkPrecache, listSiteFiles, readManifest } from '../tools/precache.mjs';

const read = (path) => readFileSync(join(ROOT, path), 'utf8');

test('manifest has the same-origin id, scope and start URL', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.id, '/bw-print/', 'id must be "/bw-print/": it resolves against the site root');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.lang, 'en-GB');
  const purposes = manifest.icons.map((icon) => icon.purpose);
  assert.ok(purposes.includes('maskable'), 'a maskable icon is listed');
  for (const icon of manifest.icons) {
    assert.ok(!icon.src.startsWith('/') && !/^https?:/.test(icon.src), `${icon.src} is relative`);
    assert.ok(existsSync(join(ROOT, icon.src)), `${icon.src} exists`);
  }
});

test('index.html links only to relative URLs that exist', () => {
  const html = read('index.html');
  const links = [...html.matchAll(/\s(?:href|src)="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(links.length >= 5);
  for (const link of links) {
    assert.ok(!link.startsWith('/') && !/^[a-z]+:/i.test(link), `${link} must be relative`);
    assert.ok(existsSync(join(ROOT, link)), `${link} exists`);
  }
});

test('the precache list is complete and its VERSION is fresh', () => {
  const result = checkPrecache();
  const hint = 'run npm run precache';
  assert.deepEqual(result.missing, [], `files missing from precache-manifest.js: ${hint}`);
  assert.deepEqual(result.extra, [], `precache-manifest.js lists files that no longer exist: ${hint}`);
  assert.equal(result.manifestHash, result.expectedHash, `precache-manifest.js is out of date: ${hint}`);
  assert.equal(result.swVersion, result.expectedHash, `the VERSION line in sw.js is out of date: ${hint}`);
});

test('the precache list holds the app shell and the libraries', () => {
  const { files } = readManifest();
  for (const required of ['./', 'index.html', 'manifest.webmanifest', 'js/app.js', 'js/worker.js', 'js/engine/index.js',
    'vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs', 'vendor/pdf-lib/pdf-lib.esm.min.js', 'icons/apple-touch-icon.png']) {
    assert.ok(files.includes(required), `${required} is precached`);
  }
  assert.ok(!files.includes('sw.js') && !files.some((file) => file.endsWith('.md')), 'no sw.js or docs in the list');
});

test('our own site files never fetch from the network', () => {
  const offenders = [];
  for (const file of ownCodeFiles()) {
    read(file).split('\n').forEach((line, index) => {
      if (isCommentLine(line)) return;
      if (/https?:\/\//.test(line.replace(/http:\/\/www\.w3\.org\/[^'"\s]*/g, ''))) offenders.push(`${file}:${index + 1}`);
      if (/\b(?:src|href)\s*=\s*["']\//.test(line) || /url\(\s*["']?\//.test(line)) offenders.push(`${file}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, [], 'absolute URLs found (use relative URLs; no CDNs)');
});

test('only js/ui/storage.js touches localStorage, and its keys start with bwprint:', () => {
  const usesStorage = (file) => codeLines(file).some((line) => /\blocalStorage\b/.test(line));
  const users = ownCodeFiles().filter((file) => file.endsWith('.js') && usesStorage(file));
  assert.deepEqual(users, ['js/ui/storage.js']);
  assert.match(read('js/ui/storage.js'), /export const PREFIX = 'bwprint:';/);
  for (const file of ownCodeFiles()) {
    const source = read(file);
    for (const match of source.matchAll(/indexedDB\.open\(\s*['"`]([^'"`]+)/g)) {
      assert.ok(match[1].startsWith('bwprint-'), `${file}: IndexedDB name ${match[1]} must start with bwprint-`);
    }
  }
});

test('the app registers ./sw.js without the HTTP cache', () => {
  const source = read('js/ui/update.js');
  assert.match(source, /register\('\.\/sw\.js', \{ updateViaCache: 'none' \}\)/);
});

test('sw.js activate deletes only old bwprint- caches', async () => {
  const sw = loadServiceWorker();
  const current = `bwprint-static-${sw.version}`;
  sw.addCaches(['otherapp-v1', 'bwprintish', 'bwprint-static-old', 'bwprint-data-old', current]);
  await sw.dispatch('activate');
  assert.deepEqual(sw.cacheNames().sort(), ['bwprintish', current, 'otherapp-v1'].sort());
  assert.equal(sw.self.claimed, true, 'takes control of open pages');
});

test('sw.js install precaches every listed file past the HTTP cache', async () => {
  const sw = loadServiceWorker();
  await sw.dispatch('install');
  const { files } = readManifest();
  const cached = sw.cachedUrls(`bwprint-static-${sw.version}`);
  assert.deepEqual(cached, files);
  assert.ok(sw.requests.every((request) => request.init?.cache === 'reload'), "every request uses cache: 'reload'");
  assert.equal(sw.self.skipped, undefined, 'install does not skip waiting');
});

test('sw.js install refuses a precache list from another version', async () => {
  const sw = loadServiceWorker({ manifestHash: 'stale0000000' });
  await assert.rejects(sw.dispatch('install'), /does not match/);
});

test('sw.js skips waiting only when asked', async () => {
  const sw = loadServiceWorker();
  sw.listeners.message({ data: { type: 'something-else' } });
  assert.equal(sw.self.skipped, undefined);
  sw.listeners.message({ data: { type: 'SKIP_WAITING' } });
  assert.equal(sw.self.skipped, true);
});

test('sw.js answers only same-origin GET requests inside its folder', () => {
  const sw = loadServiceWorker();
  const handled = (url, method = 'GET') => {
    let answered = false;
    const respondWith = (promise) => {
      answered = true;
      promise.catch(() => {}); // the sandbox has no network; only the decision matters here
    };
    sw.listeners.fetch({ request: { url, method, mode: 'no-cors' }, respondWith });
    return answered;
  };
  assert.equal(handled('https://johnbui765.github.io/bw-print/js/app.js'), true);
  assert.equal(handled('https://johnbui765.github.io/bw-print/'), true);
  assert.equal(handled('https://johnbui765.github.io/otherapp/index.html'), false);
  assert.equal(handled('https://johnbui765.github.io/bw-print-old/x.js'), false);
  assert.equal(handled('https://example.com/bw-print/x.js'), false);
  assert.equal(handled('https://johnbui765.github.io/bw-print/x', 'POST'), false);
});

// --- helpers ---------------------------------------------------------------

// Our own code: the site files minus the vendored libraries.
function ownCodeFiles() {
  return listSiteFiles()
    .filter((file) => !file.startsWith('vendor/') && /\.(html|css|js|mjs|webmanifest)$/.test(file))
    .concat(['sw.js']);
}

// The lines of a file that are not comments.
function codeLines(file) {
  return read(file).split('\n').filter((line) => !isCommentLine(line));
}

function isCommentLine(line) {
  const trimmed = line.trim();
  return trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('<!--');
}

// Runs sw.js in a sandbox. `self` collects the event listeners; `caches` is
// an in-memory stand-in for Cache Storage.
function loadServiceWorker({ manifestHash } = {}) {
  const store = new Map();
  const requests = [];
  const listeners = {};
  const self = {
    addEventListener: (type, listener) => { listeners[type] = listener; },
    clients: { claim: async () => { self.claimed = true; } },
    skipWaiting: () => { self.skipped = true; },
    registration: { scope: 'https://johnbui765.github.io/bw-print/' },
    location: new URL('https://johnbui765.github.io/bw-print/sw.js'),
  };
  const fakeCache = (entries) => ({
    addAll: async (list) => { for (const request of list) entries.set(request.url, 'cached'); },
    match: async () => undefined,
  });
  const caches = {
    keys: async () => [...store.keys()],
    delete: async (name) => store.delete(name),
    open: async (name) => {
      if (!store.has(name)) store.set(name, new Map());
      return fakeCache(store.get(name));
    },
  };
  class FakeRequest {
    constructor(url, init) {
      this.url = url;
      this.init = init;
      requests.push(this);
    }
  }
  const context = vm.createContext({
    self,
    caches,
    Request: FakeRequest,
    URL,
    fetch: async () => { throw new Error('offline'); },
    console,
    importScripts: () => {
      vm.runInContext(read('precache-manifest.js'), context);
      if (manifestHash) self.PRECACHE.hash = manifestHash;
    },
  });
  vm.runInContext(read('sw.js'), context);
  const version = /const VERSION = '([^']*)'/.exec(read('sw.js'))[1];

  return {
    self,
    listeners,
    requests,
    version,
    addCaches: (names) => names.forEach((name) => store.set(name, new Map())),
    cacheNames: () => [...store.keys()],
    cachedUrls: (name) => [...(store.get(name)?.keys() ?? [])],
    dispatch: async (type) => {
      let promise;
      listeners[type]({ waitUntil: (value) => { promise = value; } });
      await promise;
    },
  };
}
