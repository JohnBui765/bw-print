// sw.js — the service worker.
//
// A service worker is a script the browser keeps beside the app. It sits
// between the app and the network, so it can answer requests from its own
// cache. That is what makes BW Print work offline after the first visit.
//
// Its life has three steps:
//   install   download every file in precache-manifest.js into a new cache;
//   (waiting) the new version waits until the app says "go" (the update
//             banner), so a conversion is never interrupted;
//   activate  delete this app's old caches and take control of the page.
//
// All of Two's apps share one origin (johnbui765.github.io), and so one Cache
// Storage. That is why every cache name here starts with "bwprint-" and the
// clean-up only ever deletes caches with that prefix.

importScripts('./precache-manifest.js'); // defines self.PRECACHE = { hash, files }

const VERSION = '5fcc5282f1db'; // written by `npm run precache`
const PREFIX = 'bwprint-';
const CACHE = PREFIX + 'static-' + VERSION;

self.addEventListener('install', (event) => {
  event.waitUntil(precacheEverything());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(deleteOldCaches().then(() => self.clients.claim()));
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  if (!shouldHandle(event.request)) return;
  event.respondWith(cacheFirst(event.request));
});

// Downloads every listed file. `cache: 'reload'` skips the browser's HTTP
// cache, which on GitHub Pages may hold files for 10 minutes and could mix old
// files into the new version.
async function precacheEverything() {
  if (self.PRECACHE.hash !== VERSION) {
    // sw.js and precache-manifest.js come from different versions (one was
    // served from a stale cache). Fail now; the browser tries again later.
    throw new Error(`Precache list ${self.PRECACHE.hash} does not match service worker ${VERSION}.`);
  }
  const cache = await caches.open(CACHE);
  const requests = self.PRECACHE.files.map((url) => new Request(url, { cache: 'reload' }));
  await cache.addAll(requests);
}

// Deletes this app's caches from earlier versions, and nothing else.
async function deleteOldCaches() {
  const keys = await caches.keys();
  const old = keys.filter((key) => key.startsWith(PREFIX) && key !== CACHE);
  await Promise.all(old.map((key) => caches.delete(key)));
}

// Only same-origin GET requests inside this app's folder are ours.
function shouldHandle(request) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  const scope = new URL(self.registration.scope);
  return url.origin === scope.origin && url.pathname.startsWith(scope.pathname);
}

// Answers from the cache when it can, from the network when it must. When
// both fail for a page load, it falls back to the cached app shell.
async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const isPage = request.mode === 'navigate';
  const cached = await cache.match(request, { ignoreSearch: isPage });
  if (cached) return cached;
  try {
    return await fetch(request);
  } catch (error) {
    const shell = isPage ? await cache.match('./') : undefined;
    if (shell) return shell;
    throw error;
  }
}
