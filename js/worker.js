// js/worker.js — the conversion worker.
//
// A Web Worker is a second JavaScript thread. Converting a PDF can take
// seconds, and doing it here instead of on the page keeps the page responsive
// (scrolling, the Cancel button) while the engine works. The page and the
// worker talk only by messages:
//
//   page -> worker  { type: 'convert', id, bytes (ArrayBuffer), settings, fileKey }
//                   { type: 'cancel', id }   stop between two pages
//   worker -> page  { type: 'progress', id, page, pageCount }
//                   { type: 'done', id, bytes (Uint8Array), report }
//                   { type: 'error', id, code, message }   code 'cancelled' after a cancel
//
// Scanned pages take time to decode, so the worker keeps a cache for the file
// it worked on last (fileKey). Moving the Lighter/Darker slider then only
// redoes the cheap last step. A different file starts a new cache, so the
// memory of the previous one can be freed.

import { convert, createScanCache } from './engine/index.js';

let cacheFile = null;
let cache = null;
const cancelled = new Set();

self.addEventListener('message', (event) => {
  const message = event.data;
  if (message?.type === 'convert') runConversion(message);
  else if (message?.type === 'cancel') cancelled.add(message.id);
});

function cacheFor(fileKey) {
  if (fileKey !== cacheFile || !cache) {
    cacheFile = fileKey;
    cache = createScanCache();
  }
  return cache;
}

async function runConversion({ id, bytes, settings, fileKey }) {
  try {
    const result = await convert(new Uint8Array(bytes), settings, {
      onProgress: ({ page, pageCount }) => self.postMessage({ type: 'progress', id, page, pageCount }),
      isCancelled: () => cancelled.has(id),
      cache: cacheFor(fileKey),
    });
    const output = exactCopy(result.bytes);
    // Listing output.buffer "transfers" it: the page receives the memory
    // itself instead of a copy.
    self.postMessage({ type: 'done', id, bytes: output, report: result.report }, [output.buffer]);
  } catch (error) {
    self.postMessage({
      type: 'error',
      id,
      code: error?.code ?? 'internal',
      message: error?.message ?? String(error),
    });
  } finally {
    cancelled.delete(id);
  }
}

// A Uint8Array that owns its whole buffer, so transferring the buffer sends
// exactly these bytes and nothing else.
function exactCopy(bytes) {
  const isWholeBuffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
  return isWholeBuffer ? bytes : bytes.slice();
}
