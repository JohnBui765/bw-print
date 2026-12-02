// js/worker.js — the conversion worker.
//
// A Web Worker is a second JavaScript thread. Converting a PDF can take
// seconds, and doing it here instead of on the page keeps the page responsive
// (scrolling, the Cancel button) while the engine works. The page and the
// worker talk only by messages:
//
//   page -> worker  { type: 'convert', id, bytes (ArrayBuffer), settings }
//   worker -> page  { type: 'progress', id, page, pageCount }
//                   { type: 'done', id, bytes (Uint8Array), report }
//                   { type: 'error', id, code, message }
//
// To cancel, the page simply stops this worker (worker.terminate()) and
// starts a fresh one, so the engine needs no cancel logic of its own here.

import { convert } from './engine/index.js';

self.addEventListener('message', (event) => {
  const message = event.data;
  if (message?.type === 'convert') runConversion(message);
});

async function runConversion({ id, bytes, settings }) {
  try {
    const result = await convert(new Uint8Array(bytes), settings, {
      onProgress: ({ page, pageCount }) => self.postMessage({ type: 'progress', id, page, pageCount }),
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
  }
}

// A Uint8Array that owns its whole buffer, so transferring the buffer sends
// exactly these bytes and nothing else.
function exactCopy(bytes) {
  const isWholeBuffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
  return isWholeBuffer ? bytes : bytes.slice();
}
